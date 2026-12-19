// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/// USDC nativo da Celo (FiatToken da Circle): transferências comuns e EIP-3009.
interface IUSDC {
    function transfer(address to, uint256 amount) external returns (bool);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
    function receiveWithAuthorization(address from, address to, uint256 value, uint256 validAfter,
        uint256 validBefore, bytes32 nonce, uint8 v, bytes32 r, bytes32 s) external;
}

/// @title Zypay escrow v3: PIX provado por testemunhas da rede, prazos em segundos
/// @notice Contrato imutável: sem dono, sem pausa, sem atualização e sem saque administrativo.
/// O USDC só sai pelas regras abaixo. Ninguém, nem o Zypay, tem chave que movimente o saldo.
///
/// REGRAS (cada uma responde a um achado da auditoria externa de 19/12, ZYP-xxx)
/// 1. Testemunhas travam STAKE em USDC e entram nos sorteios depois de ACTIVATION_DELAY. O
///    pedido de saída vale para negociações abertas depois dele e a garantia só volta depois de
///    EXIT_DELAY, bem maior que a vida máxima de uma negociação (cerca de 4 h e 15 min).
/// 2. Sem MIN_POOL testemunhas cadastradas, nenhuma negociação abre (ZYP-001: um grupo pequeno
///    não vira oráculo). Cada negociação vale no máximo EXPOSURE x STAKE (ZYP-011).
/// 3. Comitê de 7 sorteado com o hash do bloco seguinte ao do sorteio (ninguém o conhece ao
///    abrir). Só entram testemunhas ativas na abertura e sem pedido de saída anterior a ela. Se o
///    hash não for gravado em 256 blocos, qualquer um pede outro bloco (draw). O mediador pode
///    pedir outro comitê (redraw) até MAX_ROUNDS vezes, 60 s depois do anterior (ZYP-003/004).
/// 4. Ônus da prova: só o mediador tem a conta na instituição e conduz a consulta TLS, então a
///    prova só existe a favor dele: "feito" no PAY (pagou o PIX) e "anulado" no RECEIVE (o PIX não
///    chegou e a cobrança venceu, só depois de payBy). Sem prova, o prazo encerra contra ele.
/// 5. Prova (prove): pelo menos QUORUM das 7 sorteadas assinam e abre-se CHALLENGE (90 s). Nela
///    contestam: o cliente, travando CLIENT_BOND_BPS do valor (challengeByClient), e, se a prova
///    não teve 7 de 7, qualquer sorteada que não assinou (challenge). Sem contestação, qualquer um
///    conclui (finalize). O cliente pode aceitar antes (release no PAY, abort no RECEIVE).
///    Mediador e cliente nunca entram no próprio comitê.
/// 6. Contestação sorteia uma segunda rodada de até 15 testemunhas que NÃO estavam no primeiro
///    comitê; o mediador refaz a prova TLS diante delas. Dois terços confirmando: vale a prova e
///    quem contestou perde (testemunha: a garantia; cliente: o depósito, que vai ao mediador).
///    Dois terços recusando: encerra contra o mediador e quem assinou a prova perde a garantia
///    (ZYP-002). Sem quórum em RESOLUTION: encerra contra o mediador e quem assinou a prova paga
///    multa de FINE_BPS da garantia (o mediador sumiu; ninguém perde tudo por indisponibilidade,
///    ZYP-005). Quem paga multa sai dos sorteios seguintes e recebe o resto ao sair.
/// 7. Cada fase assina uma mensagem própria (prova, contestação, segunda rodada) com chainId,
///    contrato e negociação. Assinar afirmações incompatíveis sobre a mesma negociação dá
///    punição (slash). A confirmação de cobrança fora da blockchain usa outro tipo e nunca é
///    punida (ZYP-005).
/// 8. Um mesmo PIX (ref = sha256 do E2E) só prova uma negociação do mesmo mediador (ZYP-006);
///    a chave inclui o mediador para que ninguém "queime" o E2E de outro.
/// 9. Pagamentos que o USDC recusar (carteira bloqueada pela Circle) ficam em owed e a negociação
///    termina do mesmo jeito; o dono saca depois com claimOwed (ZYP-012).
/// 10. Comissão acumulada em fees; qualquer um envia o total para FEE_WALLET (withdrawFees).
///
/// TIPOS (kind)
/// - PAY (1), Pagar PIX: o cliente deposita amount + fee + gas + reward com autorização EIP-3009
///   cujo nonce é o identificador (só vale para estes termos). "Feito": o mediador recebe
///   amount + gas e a recompensa vai às testemunhas. Desistência do mediador ou prazo: o cliente
///   recebe tudo.
/// - RECEIVE (2), Receber PIX: o mediador deposita amount; advance vai ao cliente na abertura.
///   Liberação do mediador ou prazo: o cliente recebe amount - fee - gas - advance e o mediador
///   recebe gas. "Anulado": o mediador recebe amount - advance - reward.
contract ZypayEscrowV3 {
    IUSDC public immutable usdc;
    uint256 public immutable STAKE;
    address public constant FEE_WALLET = 0x2994468a60f4843986bc0c7C604d2478aD7bDB46;
    uint256 public constant FEE_BPS = 50; // 0,5%
    uint64 public constant MIN_WINDOW = 30 seconds;
    uint64 public constant MAX_WINDOW = 5 minutes;
    uint64 public constant PAY_FALLBACK = 3 minutes;
    uint64 public constant RECEIVE_FALLBACK = 3 hours;
    uint64 public constant CHALLENGE = 90 seconds;
    uint64 public constant RESOLUTION = 1 hours;
    uint64 public constant REDRAW_AFTER = 60 seconds;
    uint64 public constant ACTIVATION_DELAY = 1 days;
    uint64 public constant EXIT_DELAY = 3 days;
    uint256 public constant MAX_GAS = 50_000;     // 0,05 USDC
    uint256 public constant MAX_ADVANCE = 50_000; // 0,05 USDC
    uint256 public constant MAX_REWARD = 100_000; // 0,10 USDC
    uint256 public constant EXPOSURE = 2;         // valor máximo = 2 x STAKE
    uint256 public constant SAMPLE = 7;
    uint256 public constant QUORUM = 5;
    uint256 public constant SAMPLE2 = 15;
    uint256 public constant QUORUM2_MIN = 10;     // a segunda rodada precisa de 10 a 15 sorteadas
    uint256 public constant MIN_POOL = 22;        // 7 + 15
    uint256 public constant MAX_ROUNDS = 3;       // sorteios do 1º comitê (inclui sementes perdidas)
    uint256 public constant MAX_RESEEDS = 3;      // sementes perdidas da 2ª rodada
    uint256 public constant CLIENT_BOND_BPS = 1_000; // 10% do valor para o cliente contestar
    uint256 public constant FINE_BPS = 2_000;     // multa de 20% da garantia
    uint8 public constant BY_CLIENT = 255;
    uint256 public constant MAX_TRIES = 96;
    uint8 public constant PAY = 1;
    uint8 public constant RECEIVE = 2;
    uint8 public constant DONE = 1;
    uint8 public constant VOID = 2;
    uint8 public constant MSG_PROOF = 1;   // prova (veredito + ref)
    uint8 public constant MSG_DISPUTE = 2; // contestação (veredito + ref contestados)
    uint8 public constant MSG_FINAL = 3;   // segunda rodada: UPHOLD ou REJECT + ref
    uint8 public constant UPHOLD = 1;
    uint8 public constant REJECT = 2;

    enum State { None, Open, Proven, Escalated, Done, Void }

    struct Terms {
        bytes32 salt;
        address mediator;
        address client;
        uint8 kind;
        uint128 amount;
        uint128 fee;
        uint128 gas;      // custo de gás do mediador, pago por quem usa o Zypay
        uint128 advance;  // RECEIVE: parte do valor do cliente entregue na abertura
        uint128 reward;   // recompensa das testemunhas que provarem
        uint64 cents;     // valor do PIX em centavos de real
        bytes32 pix;      // sha256 do código copia e cola
        uint64 window;    // segundos até payBy
    }

    struct Trade {
        address mediator;
        uint8 kind;
        State state;
        uint8 round;      // sorteio atual (1 a MAX_ROUNDS)
        uint8 verdict;    // veredito provado (Proven/Escalated)
        uint8 challenger; // posição + 1 da testemunha que contestou, ou BY_CLIENT
        uint8 reseeds;    // sementes perdidas da 2ª rodada
        uint16 signers;   // posições do comitê que assinaram a prova
        uint32 pool;      // testemunhas cadastradas na abertura
        address client;
        uint64 opened;
        uint64 payBy;
        uint64 drawBlock; // semente do comitê = hash do bloco seguinte
        uint64 drawAt;
        uint64 until;     // fim da contestação ou da segunda rodada
        uint64 escBlock;  // semente da segunda rodada = hash do bloco seguinte
        uint64 cents;
        uint128 amount;
        uint128 fee;
        uint128 gas;
        uint128 advance;
        uint128 reward;
        uint128 bond;     // depósito do cliente que contestou
        bytes32 pix;
        bytes32 seed;
        bytes32 seed2;
        bytes32 ref;
    }

    struct Witness {
        address addr;
        uint64 activeAt;
        uint64 exitAt;
        bool slashed;
        bool withdrawn;
        uint128 lost;     // multas pagas
    }

    /// Autorização EIP-3009 de quem deposita. v == 0: usa transferFrom (aprovação prévia).
    struct Auth {
        uint256 validAfter;
        uint256 validBefore;
        uint8 v;
        bytes32 r;
        bytes32 s;
    }

    mapping(bytes32 => Trade) private _trades;
    Witness[] private _witnesses;
    mapping(address => uint256) public witnessIndex; // índice + 1 do cadastro vivo
    mapping(bytes32 => bool) public usedRef;
    mapping(address => uint256) public owed;         // recompensas, punições e envios recusados
    uint256 public fees;
    uint256 public stakes;                           // garantias travadas (para conferência)

    event Opened(bytes32 indexed id, address indexed mediator, address indexed client, uint8 kind,
        uint256 amount, uint64 cents, bytes32 pix, uint64 payBy);
    event Drawn(bytes32 indexed id, uint8 round, uint64 drawBlock);
    event Proven(bytes32 indexed id, uint8 verdict, bytes32 ref, uint16 signers, uint64 until);
    event Challenged(bytes32 indexed id, uint256 position, uint64 escBlock, uint64 until);
    event Resolved(bytes32 indexed id, bool upheld);
    event Done(bytes32 indexed id, bytes32 ref, uint8 how); // 1 prova, 2 vontade, 3 prazo
    event Voided(bytes32 indexed id, uint8 how);            // 1 prova, 2 desistência, 3 prazo
    event WitnessJoined(uint256 indexed index, address indexed witness, string endpoint, uint64 activeAt);
    event WitnessLeaving(uint256 indexed index, uint64 exitAt);
    event WitnessSlashed(uint256 indexed index, bytes32 indexed id);
    event WitnessFined(uint256 indexed index, bytes32 indexed id, uint256 amount);
    event Owed(address indexed to, uint256 amount);
    event FeesWithdrawn(uint256 amount);

    error Invalid();
    error WrongState();
    error NotAllowed();
    error TooEarly();
    error TooLate();
    error BadProof();
    error NoSeed();
    error NotEnoughWitnesses();
    error TransferFailed();

    constructor(IUSDC token, uint256 stake) {
        if (address(token) == address(0) || stake == 0) revert Invalid();
        usdc = token;
        STAKE = stake;
    }

    // ------------------------------------------------------------------ testemunhas

    /// @notice Cadastra quem chama, travando STAKE (aprovação prévia ou EIP-3009 com
    /// nonce = keccak256(abi.encode("ZypayWitness/3/join", contrato, quem chama, witnessCount()))).
    function join(string calldata endpoint, Auth calldata a) external {
        if (witnessIndex[msg.sender] != 0 || bytes(endpoint).length == 0 || bytes(endpoint).length > 256) revert Invalid();
        uint64 activeAt = uint64(block.timestamp) + ACTIVATION_DELAY;
        uint256 index = _witnesses.length;
        _witnesses.push(Witness(msg.sender, activeAt, 0, false, false, 0));
        witnessIndex[msg.sender] = index + 1;
        stakes += STAKE;
        emit WitnessJoined(index, msg.sender, endpoint, activeAt);
        _pull(msg.sender, STAKE, keccak256(abi.encode("ZypayWitness/3/join", address(this), msg.sender, index)), a);
    }

    function leave() external {
        uint256 i = witnessIndex[msg.sender];
        if (i == 0) revert NotAllowed();
        Witness storage w = _witnesses[i - 1];
        if (w.exitAt != 0) revert WrongState();
        w.exitAt = uint64(block.timestamp);
        emit WitnessLeaving(i - 1, w.exitAt);
    }

    function withdrawStake() external {
        uint256 i = witnessIndex[msg.sender];
        if (i == 0) revert NotAllowed();
        Witness storage w = _witnesses[i - 1];
        if (w.exitAt == 0 || block.timestamp <= uint256(w.exitAt) + EXIT_DELAY) revert TooEarly();
        witnessIndex[msg.sender] = 0;
        w.withdrawn = true;
        if (!w.slashed) {
            uint256 left = STAKE - w.lost;
            stakes -= left;
            _send(msg.sender, left);
        }
    }

    /// @notice Pune quem assinou duas afirmações incompatíveis sobre a mesma negociação.
    /// Metade da garantia vai para quem denunciou, metade para a comissão.
    function slash(uint256 index, bytes32 id, uint8 typeA, uint8 verdictA, bytes32 refA, bytes calldata sigA,
        uint8 typeB, uint8 verdictB, bytes32 refB, bytes calldata sigB) external {
        if (index >= _witnesses.length || sigA.length != 64 || sigB.length != 64) revert Invalid();
        if (!_incompatible(typeA, verdictA, refA, typeB, verdictB, refB)) revert Invalid();
        Witness storage w = _witnesses[index];
        if (w.slashed) revert Invalid();
        if (!_recover(digest(id, typeA, verdictA, refA), sigA, w.addr) ||
            !_recover(digest(id, typeB, verdictB, refB), sigB, w.addr)) revert BadProof();
        _slash(index, id, msg.sender);
    }

    function witnessCount() external view returns (uint256) {
        return _witnesses.length;
    }

    function witness(uint256 index) external view returns (Witness memory) {
        return _witnesses[index];
    }

    // ------------------------------------------------------------------ negociações

    function trades(bytes32 id) external view returns (Trade memory) {
        return _trades[id];
    }

    function minFee(uint256 amount) public pure returns (uint256) {
        return (amount * FEE_BPS + 9_999) / 10_000;
    }

    /// O identificador é o hash dos termos completos e também o nonce da autorização EIP-3009.
    function tradeId(Terms calldata p) public pure returns (bytes32) {
        return keccak256(abi.encode(p));
    }

    /// Mensagem que a testemunha assina (sha256, como o OpenSSL assina direto). kind separa as
    /// fases; chainId e contrato separam redes e versões; id prende tudo aos termos.
    function digest(bytes32 id, uint8 kind, uint8 verdict, bytes32 ref) public view returns (bytes32) {
        return sha256(abi.encodePacked("ZypayWitness/3", block.chainid, address(this), id, kind, verdict, ref));
    }

    /// @notice Abre a negociação. Quem chama é sempre o mediador.
    function open(Terms calldata p, Auth calldata a) external returns (bytes32 id) {
        if (msg.sender != p.mediator) revert NotAllowed();
        if (p.mediator == address(0) || p.client == address(0) || p.mediator == p.client ||
            (p.kind != PAY && p.kind != RECEIVE) || p.amount == 0 || p.amount > STAKE * EXPOSURE ||
            p.fee < minFee(p.amount) || p.gas > MAX_GAS || p.advance > MAX_ADVANCE || p.reward > MAX_REWARD ||
            p.cents == 0 || p.pix == bytes32(0) || p.window < MIN_WINDOW || p.window > MAX_WINDOW) revert Invalid();
        if (p.kind == PAY && p.advance != 0) revert Invalid();
        if (p.kind == RECEIVE && uint256(p.fee) + p.gas + p.advance + p.reward >= p.amount) revert Invalid();
        if (_witnesses.length < MIN_POOL) revert NotEnoughWitnesses();
        id = tradeId(p);
        Trade storage t = _trades[id];
        if (t.state != State.None) revert WrongState();
        t.mediator = p.mediator;
        t.kind = p.kind;
        t.state = State.Open;
        t.round = 1;
        t.pool = uint32(_witnesses.length);
        t.client = p.client;
        t.opened = uint64(block.timestamp);
        t.payBy = uint64(block.timestamp) + p.window;
        t.drawBlock = uint64(block.number);
        t.drawAt = uint64(block.timestamp);
        t.cents = p.cents;
        t.amount = p.amount;
        t.fee = p.fee;
        t.gas = p.gas;
        t.advance = p.advance;
        t.reward = p.reward;
        t.pix = p.pix;
        emit Opened(id, p.mediator, p.client, p.kind, p.amount, p.cents, p.pix, t.payBy);
        if (p.kind == PAY) _pull(p.client, uint256(p.amount) + p.fee + p.gas + p.reward, id, a);
        else {
            _pull(p.mediator, p.amount, id, a);
            _send(p.client, p.advance);
        }
    }

    /// @notice Grava a semente do comitê atual. Se o hash já saiu da janela de 256 blocos, marca
    /// um bloco novo (qualquer um pode chamar; o app chama logo depois de abrir).
    function draw(bytes32 id) public returns (bytes32) {
        Trade storage t = _trades[id];
        if (t.state != State.Open) revert WrongState();
        if (t.seed != 0) return t.seed;
        if (block.number <= uint256(t.drawBlock) + 1) revert NoSeed();
        bytes32 h = blockhash(uint256(t.drawBlock) + 1);
        if (h == 0) {
            // Semente perdida conta como novo sorteio: deixar passar 256 blocos não dá sorteio grátis.
            if (t.round >= MAX_ROUNDS) revert TooLate();
            t.round += 1;
            t.drawBlock = uint64(block.number);
            emit Drawn(id, t.round, t.drawBlock);
            return 0;
        }
        t.seed = h;
        return h;
    }

    /// @notice O mediador pede outro comitê quando o atual não responde.
    function redraw(bytes32 id) external {
        Trade storage t = _trades[id];
        if (t.state != State.Open) revert WrongState();
        if (msg.sender != t.mediator) revert NotAllowed();
        if (t.round >= MAX_ROUNDS) revert TooLate();
        if (block.timestamp < uint256(t.drawAt) + REDRAW_AFTER) revert TooEarly();
        t.round += 1;
        t.drawBlock = uint64(block.number);
        t.drawAt = uint64(block.timestamp);
        t.seed = 0;
        emit Drawn(id, t.round, t.drawBlock);
    }

    /// @notice Índices do comitê atual (vazio enquanto não há semente).
    function committee(bytes32 id) public view returns (uint256[] memory) {
        Trade storage t = _trades[id];
        bytes32 seed = t.seed;
        if (seed == 0 && t.state == State.Open && block.number > uint256(t.drawBlock) + 1) seed = blockhash(uint256(t.drawBlock) + 1);
        if (seed == 0) return new uint256[](0);
        return _first(id, t, seed);
    }

    /// @notice Índices da segunda rodada (vazio sem contestação ou antes da semente).
    function committee2(bytes32 id) public view returns (uint256[] memory) {
        Trade storage t = _trades[id];
        bytes32 seed = t.seed2;
        if (seed == 0 && t.state == State.Escalated && block.number > uint256(t.escBlock) + 1) seed = blockhash(uint256(t.escBlock) + 1);
        if (seed == 0) return new uint256[](0);
        return _second(id, t, seed);
    }

    /// @notice Prova a favor do mediador. ref: sha256 do E2E no "feito", zero no "anulado".
    function prove(bytes32 id, uint8 verdict, bytes32 ref, bytes calldata proof) external {
        Trade storage t = _trades[id];
        if (t.state != State.Open) revert WrongState();
        if (t.kind == PAY) {
            if (verdict != DONE || ref == 0) revert NotAllowed();
            bytes32 key = keccak256(abi.encode(t.mediator, ref));
            if (usedRef[key]) revert Invalid();
            usedRef[key] = true;
        } else {
            if (verdict != VOID || ref != 0) revert NotAllowed();
            if (block.timestamp <= t.payBy) revert TooEarly();
        }
        bytes32 seed = draw(id);
        if (seed == 0) revert NoSeed();
        uint256[] memory chosen = _first(id, t, seed);
        if (chosen.length < SAMPLE) revert NotEnoughWitnesses();
        (uint256 mask, uint256 count) = _verify(chosen, digest(id, MSG_PROOF, verdict, ref), proof);
        if (count < QUORUM) revert BadProof();
        t.verdict = verdict;
        t.ref = ref;
        t.signers = uint16(mask);
        t.state = State.Proven;
        t.until = uint64(block.timestamp) + CHALLENGE;
        emit Proven(id, verdict, ref, uint16(mask), t.until);
    }

    /// @notice Sorteada que não assinou contesta a prova dentro da janela.
    function challenge(bytes32 id, uint256 position, bytes calldata sig) external {
        Trade storage t = _trades[id];
        if (t.state != State.Proven) revert WrongState();
        if (block.timestamp > t.until) revert TooLate();
        uint256[] memory chosen = _first(id, t, t.seed);
        if (position >= chosen.length || t.signers & (1 << position) != 0 || sig.length != 64) revert Invalid();
        Witness storage w = _witnesses[chosen[position]];
        if (w.slashed || !_recover(digest(id, MSG_DISPUTE, t.verdict, t.ref), sig, w.addr)) revert BadProof();
        _escalate(id, t, uint8(position + 1), position);
    }

    /// @notice O cliente contesta a prova travando CLIENT_BOND_BPS do valor (aprovação prévia ou
    /// EIP-3009 com nonce = keccak256(abi.encode("ZypayChallenge/3", id))).
    function challengeByClient(bytes32 id, Auth calldata a) external {
        Trade storage t = _trades[id];
        if (t.state != State.Proven) revert WrongState();
        if (block.timestamp > t.until) revert TooLate();
        if (msg.sender != t.client) revert NotAllowed();
        uint256 bond = bondOf(t.amount);
        t.bond = uint128(bond);
        _escalate(id, t, BY_CLIENT, type(uint256).max);
        _pull(t.client, bond, keccak256(abi.encode("ZypayChallenge/3", id)), a);
    }

    function bondOf(uint256 amount) public pure returns (uint256) {
        return (amount * CLIENT_BOND_BPS + 9_999) / 10_000;
    }

    function _escalate(bytes32 id, Trade storage t, uint8 challenger, uint256 position) private {
        t.state = State.Escalated;
        t.challenger = challenger;
        t.escBlock = uint64(block.number);
        t.until = uint64(block.timestamp) + RESOLUTION;
        emit Challenged(id, position, t.escBlock, t.until);
    }

    /// @notice Grava a semente da segunda rodada (mesma regra de draw).
    function draw2(bytes32 id) public returns (bytes32) {
        Trade storage t = _trades[id];
        if (t.state != State.Escalated) revert WrongState();
        if (t.seed2 != 0) return t.seed2;
        if (block.number <= uint256(t.escBlock) + 1) revert NoSeed();
        bytes32 h = blockhash(uint256(t.escBlock) + 1);
        if (h == 0) {
            if (t.reseeds >= MAX_RESEEDS) revert TooLate();
            t.reseeds += 1;
            t.escBlock = uint64(block.number);
            emit Challenged(id, t.challenger == BY_CLIENT ? type(uint256).max : t.challenger - 1, t.escBlock, t.until);
            return 0;
        }
        t.seed2 = h;
        return h;
    }

    /// @notice Segunda rodada: upheld = a prova foi refeita diante do novo comitê e confere.
    function resolve(bytes32 id, bool upheld, bytes calldata proof) external {
        Trade storage t = _trades[id];
        if (t.state != State.Escalated) revert WrongState();
        if (block.timestamp > t.until) revert TooLate();
        bytes32 seed = draw2(id);
        if (seed == 0) revert NoSeed();
        uint256[] memory chosen = _second(id, t, seed);
        if (chosen.length < QUORUM2_MIN) revert NotEnoughWitnesses();
        (uint256 mask, uint256 count) = _verify(chosen, digest(id, MSG_FINAL, upheld ? UPHOLD : REJECT, t.ref), proof);
        if (count * 3 < chosen.length * 2) revert BadProof();
        emit Resolved(id, upheld);
        _reward(t, chosen, mask);
        uint256[] memory first = _first(id, t, t.seed);
        bool byClient = t.challenger == BY_CLIENT;
        if (upheld) {
            if (byClient) _send(t.mediator, t.bond); // contestação falsa do cliente: depósito ao mediador
            else _slash(first[t.challenger - 1], id, t.mediator);
            _settle(id, t, t.verdict == DONE, 1);
        } else {
            address winner = byClient ? t.client : _witnesses[first[t.challenger - 1]].addr;
            for (uint256 j = 0; j < first.length; ++j)
                if (t.signers & (1 << j) != 0) _slash(first[j], id, winner);
            _send(t.client, t.bond);
            _settle(id, t, t.kind == RECEIVE, 1); // contra o mediador
        }
    }

    /// @notice Conclui a prova sem contestação, ou encerra a segunda rodada sem quórum.
    function finalize(bytes32 id) external {
        Trade storage t = _trades[id];
        if (t.state == State.Proven) {
            if (block.timestamp <= t.until) revert TooEarly();
            _reward(t, _first(id, t, t.seed), t.signers);
            _settle(id, t, t.verdict == DONE, 1);
        } else if (t.state == State.Escalated) {
            if (block.timestamp <= t.until) revert TooEarly();
            // O mediador não refez a prova: encerra contra ele, quem assinou paga multa (não perde
            // tudo, pode ter sido só indisponibilidade), o depósito do cliente volta.
            uint256[] memory first = _first(id, t, t.seed);
            address winner = t.challenger == BY_CLIENT ? t.client : _witnesses[first[t.challenger - 1]].addr;
            for (uint256 j = 0; j < first.length; ++j)
                if (t.signers & (1 << j) != 0) _fine(first[j], id, winner);
            _send(t.client, t.bond);
            _settle(id, t, t.kind == RECEIVE, 3);
        } else revert WrongState();
    }

    /// @notice PAY: o cliente confirma o PIX e libera o mediador. RECEIVE: o mediador libera o
    /// cliente. O mediador só desiste antes de apresentar prova: depois dela, desistir livraria as
    /// testemunhas cúmplices da punição (o resultado vem da prova, da contestação ou do prazo).
    function release(bytes32 id) external {
        Trade storage t = _trades[id];
        if (t.kind == PAY) _concede(id, t);
        else {
            if (t.state != State.Open) revert WrongState();
            if (msg.sender != t.mediator) revert NotAllowed();
            _settle(id, t, true, 2);
        }
    }

    /// @notice PAY: o mediador desiste e devolve tudo ao cliente. RECEIVE: o cliente desiste e
    /// devolve ao mediador. Mesma regra de release para o mediador.
    function abort(bytes32 id) external {
        Trade storage t = _trades[id];
        if (t.kind == RECEIVE) _concede(id, t);
        else {
            if (t.state != State.Open) revert WrongState();
            if (msg.sender != t.mediator) revert NotAllowed();
            _settle(id, t, false, 2);
        }
    }

    /// O cliente aceita o resultado a favor do mediador a qualquer momento. Se tinha contestado,
    /// o depósito vai ao mediador (contestação retirada).
    function _concede(bytes32 id, Trade storage t) private {
        if (t.state != State.Open && t.state != State.Proven && t.state != State.Escalated) revert WrongState();
        if (msg.sender != t.client) revert NotAllowed();
        _send(t.mediator, t.bond);
        if (t.state == State.Open) return _settle(id, t, t.kind == PAY, 2);
        // Já havia prova: quem assinou recebe a recompensa.
        _reward(t, _first(id, t, t.seed), t.signers);
        _settle(id, t, t.kind == PAY, 1);
    }

    /// @notice Sem prova depois do prazo, encerra contra o mediador (ônus da prova).
    function expire(bytes32 id) external {
        Trade storage t = _trades[id];
        if (t.state != State.Open) revert WrongState();
        uint256 from = t.payBy > t.drawAt ? t.payBy : t.drawAt;
        if (block.timestamp <= from + (t.kind == PAY ? PAY_FALLBACK : RECEIVE_FALLBACK)) revert TooEarly();
        _settle(id, t, t.kind == RECEIVE, 3);
    }

    function withdrawFees() external {
        uint256 value = fees;
        if (value == 0) revert Invalid();
        fees = 0;
        emit FeesWithdrawn(value);
        if (!usdc.transfer(FEE_WALLET, value)) revert TransferFailed();
    }

    /// @notice Saca recompensas, metades de garantias punidas e envios que o USDC recusou.
    function claimOwed() external {
        uint256 value = owed[msg.sender];
        if (value == 0) revert Invalid();
        owed[msg.sender] = 0;
        if (!usdc.transfer(msg.sender, value)) revert TransferFailed();
    }

    // ------------------------------------------------------------------ interno

    /// done = true: resultado "feito" (PAY: mediador recebe; RECEIVE: cliente recebe).
    /// how: 1 prova (recompensa já distribuída), 2 vontade, 3 prazo (recompensa volta a quem pagou).
    function _settle(bytes32 id, Trade storage t, bool done, uint8 how) private {
        uint256 back = how == 1 ? 0 : t.reward;
        if (done) {
            t.state = State.Done;
            emit Done(id, t.ref, how);
            fees += t.fee;
            if (t.kind == PAY) {
                _send(t.mediator, uint256(t.amount) + t.gas);
                _send(t.client, back);
            } else {
                _send(t.client, uint256(t.amount) - t.fee - t.gas - t.advance - t.reward + back);
                _send(t.mediator, t.gas);
            }
        } else {
            t.state = State.Void;
            emit Voided(id, how);
            if (t.kind == PAY) _send(t.client, uint256(t.amount) + t.fee + t.gas + back);
            else _send(t.mediator, uint256(t.amount) - t.advance - t.reward + back);
        }
    }

    /// Divide a recompensa entre quem assinou; o resto da divisão vai à comissão.
    function _reward(Trade storage t, uint256[] memory chosen, uint256 mask) private {
        uint256 count;
        for (uint256 j = 0; j < chosen.length; ++j) if (mask & (1 << j) != 0) ++count;
        uint256 share = count == 0 ? 0 : t.reward / count;
        for (uint256 j = 0; j < chosen.length; ++j)
            if (mask & (1 << j) != 0) owed[_witnesses[chosen[j]].addr] += share;
        fees += t.reward - share * count;
    }

    /// Confere assinaturas r || s de posições distintas do comitê e não punidas.
    function _verify(uint256[] memory chosen, bytes32 d, bytes calldata proof) private view returns (uint256 mask, uint256 count) {
        uint256 n = chosen.length;
        if (proof.length == 0 || proof.length % 64 != 0 || proof.length / 64 > n) revert BadProof();
        for (uint256 k = 0; k < proof.length; k += 64) {
            bytes32 r = bytes32(proof[k:k + 32]);
            bytes32 s = bytes32(proof[k + 32:k + 64]);
            if (r == 0 || s == 0) revert BadProof();
            address a1 = ecrecover(d, 27, r, s);
            address a2 = ecrecover(d, 28, r, s);
            bool found;
            for (uint256 j = 0; j < n; ++j) {
                Witness storage w = _witnesses[chosen[j]];
                if (w.addr == a1 || w.addr == a2) {
                    if (mask & (1 << j) != 0 || w.slashed) revert BadProof();
                    mask |= 1 << j;
                    ++count;
                    found = true;
                    break;
                }
            }
            if (!found) revert BadProof();
        }
    }

    /// Pares de mensagens que uma testemunha honesta nunca assina juntas.
    function _incompatible(uint8 ta, uint8 va, bytes32 ra, uint8 tb, uint8 vb, bytes32 rb) private pure returns (bool) {
        if (ta > tb) (ta, va, ra, tb, vb, rb) = (tb, vb, rb, ta, va, ra);
        if (va == 0 || vb == 0 || va > 2 || vb > 2) return false;
        if (ta == MSG_PROOF && tb == MSG_PROOF) return va != vb || ra != rb;          // duas provas diferentes
        if (ta == MSG_PROOF && tb == MSG_DISPUTE) return va == vb && ra == rb;        // prova e contesta a mesma coisa
        if (ta == MSG_PROOF && tb == MSG_FINAL) return vb == REJECT && ra == rb;      // prova e depois diz que não há prova
        if (ta == MSG_DISPUTE && tb == MSG_FINAL) return vb == UPHOLD && ra == rb;    // contesta e depois confirma
        if (ta == MSG_FINAL && tb == MSG_FINAL) return va != vb && ra == rb;          // confirma e recusa
        return false;
    }

    /// Garantia punida: metade para o beneficiário (zero = toda para a comissão), metade para a comissão.
    function _slash(uint256 index, bytes32 id, address beneficiary) private {
        Witness storage w = _witnesses[index];
        if (w.slashed) return;
        w.slashed = true;
        if (w.exitAt == 0) w.exitAt = uint64(block.timestamp);
        emit WitnessSlashed(index, id);
        if (w.withdrawn) return; // a garantia já saiu (só acontece depois de EXIT_DELAY)
        _take(STAKE - w.lost, beneficiary);
    }

    /// Multa: tira FINE_BPS da garantia e retira a testemunha dos sorteios seguintes.
    function _fine(uint256 index, bytes32 id, address beneficiary) private {
        Witness storage w = _witnesses[index];
        if (w.slashed || w.withdrawn) return;
        uint256 left = STAKE - w.lost;
        uint256 value = STAKE * FINE_BPS / 10_000;
        if (value > left) value = left;
        w.lost += uint128(value);
        if (w.exitAt == 0) w.exitAt = uint64(block.timestamp);
        emit WitnessFined(index, id, value);
        _take(value, beneficiary);
    }

    function _take(uint256 value, address beneficiary) private {
        stakes -= value;
        uint256 half = beneficiary == address(0) ? 0 : value / 2;
        fees += value - half;
        if (half != 0) {
            owed[beneficiary] += half;
            emit Owed(beneficiary, half);
        }
    }

    function _first(bytes32 id, Trade storage t, bytes32 seed) private view returns (uint256[] memory) {
        return _select(keccak256(abi.encode(id, t.round)), seed, t, SAMPLE, new uint256[](0));
    }

    function _second(bytes32 id, Trade storage t, bytes32 seed) private view returns (uint256[] memory) {
        return _select(keccak256(abi.encode(id, "final")), seed, t, SAMPLE2, _first(id, t, t.seed));
    }

    /// Sorteio determinístico: só a semente, o rótulo, o cadastro na abertura e o horário da abertura
    /// entram. Saídas e punições posteriores não mudam o resultado. Mediador e cliente ficam de fora.
    function _select(bytes32 label, bytes32 seed, Trade storage t, uint256 size, uint256[] memory skip)
        private view returns (uint256[] memory out)
    {
        uint256[] memory picked = new uint256[](size);
        uint256 n;
        uint256 pool = t.pool;
        uint64 opened = t.opened;
        for (uint256 i = 0; i < MAX_TRIES && n < size && pool != 0; ++i) {
            uint256 index = uint256(keccak256(abi.encode(seed, label, i))) % pool;
            Witness storage w = _witnesses[index];
            if (w.activeAt > opened || (w.exitAt != 0 && w.exitAt < opened)) continue;
            if (w.addr == t.mediator || w.addr == t.client) continue;
            bool dup;
            for (uint256 j = 0; j < n && !dup; ++j) dup = picked[j] == index;
            for (uint256 j = 0; j < skip.length && !dup; ++j) dup = skip[j] == index;
            if (!dup) picked[n++] = index;
        }
        out = new uint256[](n);
        for (uint256 j = 0; j < n; ++j) out[j] = picked[j];
    }

    function _recover(bytes32 d, bytes calldata sig, address expected) private pure returns (bool) {
        bytes32 r = bytes32(sig[0:32]);
        bytes32 s = bytes32(sig[32:64]);
        if (r == 0 || s == 0 || expected == address(0)) return false;
        return ecrecover(d, 27, r, s) == expected || ecrecover(d, 28, r, s) == expected;
    }

    function _pull(address from, uint256 value, bytes32 nonce, Auth calldata a) private {
        if (value == 0) return;
        if (a.v == 0) {
            if (!usdc.transferFrom(from, address(this), value)) revert TransferFailed();
        } else {
            usdc.receiveWithAuthorization(from, address(this), value, a.validAfter, a.validBefore, nonce, a.v, a.r, a.s);
        }
    }

    /// Entrega; se o USDC recusar (carteira bloqueada), guarda em owed e segue.
    function _send(address to, uint256 value) private {
        if (value == 0) return;
        try usdc.transfer(to, value) returns (bool ok) {
            if (ok) return;
        } catch {}
        owed[to] += value;
        emit Owed(to, value);
    }
}
