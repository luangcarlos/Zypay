// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/// USDC nativo da Celo (FiatToken da Circle): transferências comuns e EIP-3009.
interface IUSDC {
    function transfer(address to, uint256 amount) external returns (bool);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
    function receiveWithAuthorization(address from, address to, uint256 value, uint256 validAfter,
        uint256 validBefore, bytes32 nonce, uint8 v, bytes32 r, bytes32 s) external;
}

/// @title Zypay escrow v3: PIX provado por testemunhas da rede, prazo em segundos
/// @notice Contrato imutável, sem dono, sem pausa, sem atualização e sem saque administrativo.
/// O USDC só sai pelas regras abaixo. Ninguém (nem o Zypay) tem chave que movimente o saldo.
///
/// RESUMO DAS REGRAS
/// 1. Testemunhas: qualquer endereço trava STAKE em USDC e vira testemunha depois de
///    ACTIVATION_DELAY. Para sair, pede a saída e só retira a garantia depois de EXIT_DELAY,
///    que é maior que a vida máxima de qualquer negociação.
/// 2. Sorteio: cada negociação sorteia até SAMPLE testemunhas com o hash do bloco seguinte ao da
///    abertura (ninguém conhece esse hash ao montar a abertura, então o mediador não escolhe
///    as testemunhas). Só entram testemunhas cadastradas antes da abertura, ativas na hora da
///    abertura e sem pedido de saída (ou punição) num segundo anterior a ela. O resultado nunca
///    muda depois: saídas e punições no mesmo segundo ou depois não alteram o sorteio.
/// 3. Prova: dois terços das sorteadas (5 de 7, arredondado para cima) assinam o veredito.
///    A prova só existe a favor do mediador, que é quem tem a conta na instituição e conduz a
///    consulta TLS: "feito" no PAY (ele pagou o PIX) e "anulado" no RECEIVE (o PIX não chegou e
///    a cobrança venceu ou foi apagada), este só depois de payBy. O resultado a favor do
///    cliente nunca depende de testemunhas: vem da vontade do mediador (release/abort) ou do
///    prazo (expire). Assim, testemunhas compradas pelo cliente não têm o que fazer. Assinaturas secp256k1 sobre sha256,
///    r || s com 64 bytes cada (o OpenSSL não informa o bit de recuperação; as duas
///    possibilidades são testadas e só a chave da testemunha recupera o endereço dela).
/// 4. Um mesmo PIX (ref) só prova uma negociação: ref usado nunca serve de novo.
/// 5. Testemunha que assina vereditos contraditórios na mesma negociação perde a garantia:
///    qualquer um envia as duas assinaturas, metade vai para quem denunciou e metade para a
///    comissão, e as assinaturas dela deixam de contar.
/// 6. Prazos em segundos (30 s a 5 min; o app usa 1 minuto). Ninguém é multado num
///    cancelamento: cada um recebe de volta o que travou, menos a recompensa das testemunhas
///    quando houve veredito.
/// 7. Ônus da prova: quem tem a informação (o mediador, dono da conta na instituição) é quem
///    precisa provar. Sem veredito depois de payBy + fallback, qualquer um encerra (expire)
///    contra o mediador: no PAY o cliente recebe tudo de volta (o mediador não provou que pagou);
///    no RECEIVE o cliente recebe o USDC (o mediador não provou que o PIX não chegou). Antes
///    disso, quem perderia com o "feito" pode concluir (release) e quem ganharia pode desistir
///    (abort).
/// 8. Comissão acumulada no contrato; qualquer um envia o total para FEE_WALLET. Um bloqueio da
///    carteira de taxas nunca trava negociações. Recompensas das testemunhas também ficam
///    acumuladas e cada uma saca a sua.
///
/// TIPOS (kind)
/// - PAY (1), Pagar PIX: o cliente deposita amount + fee + gas + reward com uma autorização
///   EIP-3009 cujo nonce é o identificador (a assinatura só vale para estes termos). O mediador
///   paga o código PIX (sha256 em pix). "Feito": mediador recebe amount + gas e a recompensa vai
///   às testemunhas. Desistência do mediador ou prazo (payBy + 3 min): o cliente recebe tudo.
/// - RECEIVE (2), Receber PIX: o mediador deposita amount; advance vai ao cliente na hora (gás).
///   A cobrança (sha256 em pix) é da conta do mediador. "Feito" (PIX recebido): o cliente recebe
///   amount - fee - gas - reward - advance e o mediador recebe gas. "Anulado" (nada recebido e
///   cobrança vencida ou apagada): o mediador recebe amount - advance - reward. Sem prova em
///   payBy + 3 h, o cliente recebe como no "feito" (sem recompensa a descontar).
contract ZypayEscrowV3 {
    IUSDC public immutable usdc;
    uint256 public immutable STAKE;
    address public constant FEE_WALLET = 0x2994468a60f4843986bc0c7C604d2478aD7bDB46;
    uint256 public constant FEE_BPS = 50; // 0,5%
    uint64 public constant MIN_WINDOW = 30 seconds;
    uint64 public constant MAX_WINDOW = 5 minutes;
    uint64 public constant PAY_FALLBACK = 3 minutes;
    uint64 public constant RECEIVE_FALLBACK = 3 hours;
    uint64 public constant ACTIVATION_DELAY = 1 days;
    uint64 public constant EXIT_DELAY = 3 days;
    uint256 public constant MAX_GAS = 50_000;     // 0,05 USDC
    uint256 public constant MAX_ADVANCE = 50_000; // 0,05 USDC
    uint256 public constant MAX_REWARD = 100_000; // 0,10 USDC
    uint256 public constant SAMPLE = 7;
    uint256 public constant MAX_TRIES = 48;
    uint8 public constant PAY = 1;
    uint8 public constant RECEIVE = 2;
    uint8 public constant DONE = 1;
    uint8 public constant VOID = 2;

    enum State { None, Open, Done, Void }

    struct Terms {
        bytes32 salt;
        address mediator;
        address client;
        uint8 kind;
        uint128 amount;
        uint128 fee;
        uint128 gas;      // custo de gás do mediador, pago por quem usa o Zypay
        uint128 advance;  // RECEIVE: parte do valor do cliente entregue na abertura
        uint128 reward;   // recompensa dividida entre as testemunhas que assinaram o veredito
        uint64 cents;     // valor do PIX em centavos de real
        bytes32 pix;      // sha256 do código copia e cola
        uint64 window;    // segundos até payBy
    }

    struct Trade {
        address mediator;
        uint8 kind;
        State state;
        uint32 pool;      // testemunhas cadastradas na abertura
        uint64 opened;    // horário da abertura
        address client;
        uint64 payBy;
        uint64 openBlock;
        uint128 amount;
        uint128 fee;
        uint128 gas;
        uint128 advance;
        uint128 reward;
        uint64 cents;
        bytes32 pix;
        bytes32 seed;     // hash do bloco seguinte ao da abertura (gravado no primeiro uso)
        bytes32 ref;      // identificador do PIX provado ("feito")
    }

    struct Witness {
        address addr;
        uint64 activeAt;
        uint64 exitAt;    // 0 = sem pedido de saída
        bool slashed;
        bool withdrawn;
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
    mapping(address => uint256) public rewards;
    uint256 public fees;

    event Opened(bytes32 indexed id, address indexed mediator, address indexed client, uint8 kind,
        uint256 amount, uint64 cents, bytes32 pix, uint64 payBy);
    event Done(bytes32 indexed id, bytes32 ref, uint8 how); // 1 prova, 2 vontade de quem paga, 3 prazo
    event Voided(bytes32 indexed id, uint8 how);            // 1 prova, 2 desistência, 3 prazo
    event WitnessJoined(uint256 indexed index, address indexed witness, string endpoint, uint64 activeAt);
    event WitnessLeaving(uint256 indexed index, uint64 exitAt);
    event WitnessSlashed(uint256 indexed index, bytes32 indexed id, address reporter);
    event FeesWithdrawn(uint256 amount);

    error Invalid();
    error WrongState();
    error NotAllowed();
    error TooEarly();
    error BadProof();
    error NoSeed();
    error TransferFailed();

    constructor(IUSDC token, uint256 stake) {
        if (address(token) == address(0) || stake == 0) revert Invalid();
        usdc = token;
        STAKE = stake;
    }

    // ------------------------------------------------------------------ testemunhas

    /// @notice Cadastra quem chama como testemunha, travando STAKE (aprovação prévia ou EIP-3009
    /// com nonce = keccak256("ZypayWitness/3/join", contrato, quem chama, witnessCount())).
    function join(string calldata endpoint, Auth calldata a) external {
        if (witnessIndex[msg.sender] != 0 || bytes(endpoint).length == 0 || bytes(endpoint).length > 256) revert Invalid();
        uint64 activeAt = uint64(block.timestamp) + ACTIVATION_DELAY;
        _witnesses.push(Witness(msg.sender, activeAt, 0, false, false));
        uint256 index = _witnesses.length - 1;
        witnessIndex[msg.sender] = index + 1;
        emit WitnessJoined(index, msg.sender, endpoint, activeAt);
        _pull(msg.sender, STAKE, keccak256(abi.encode("ZypayWitness/3/join", address(this), msg.sender, index)), a);
    }

    /// @notice Pede a saída. Vale só para negociações abertas depois deste momento.
    function leave() external {
        uint256 i = witnessIndex[msg.sender];
        if (i == 0) revert NotAllowed();
        Witness storage w = _witnesses[i - 1];
        if (w.exitAt != 0) revert WrongState();
        w.exitAt = uint64(block.timestamp);
        emit WitnessLeaving(i - 1, w.exitAt);
    }

    /// @notice Retira a garantia depois de EXIT_DELAY. O cadastro antigo fica no histórico
    /// (os sorteios já feitos não mudam) e o endereço pode se cadastrar de novo.
    function withdrawStake() external {
        uint256 i = witnessIndex[msg.sender];
        if (i == 0) revert NotAllowed();
        Witness storage w = _witnesses[i - 1];
        if (w.exitAt == 0 || block.timestamp <= uint256(w.exitAt) + EXIT_DELAY) revert TooEarly();
        witnessIndex[msg.sender] = 0;
        w.withdrawn = true;
        if (!w.slashed) _send(msg.sender, STAKE);
    }

    /// @notice Pune quem assinou dois vereditos diferentes para a mesma negociação.
    function slash(uint256 index, bytes32 id, uint8 verdictA, bytes32 refA, bytes calldata sigA,
        uint8 verdictB, bytes32 refB, bytes calldata sigB) external {
        if (index >= _witnesses.length) revert Invalid();
        Witness storage w = _witnesses[index];
        if (w.slashed || (verdictA == verdictB && refA == refB)) revert Invalid();
        if (sigA.length != 64 || sigB.length != 64) revert Invalid();
        if (_recover(verdictDigest(id, verdictA, refA), sigA, w.addr) == false ||
            _recover(verdictDigest(id, verdictB, refB), sigB, w.addr) == false) revert BadProof();
        w.slashed = true;
        if (w.exitAt == 0) w.exitAt = uint64(block.timestamp);
        emit WitnessSlashed(index, id, msg.sender);
        if (!w.withdrawn) {
            fees += STAKE - STAKE / 2;
            _send(msg.sender, STAKE / 2);
        }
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

    /// O identificador é o hash dos termos completos: também é o nonce da autorização EIP-3009.
    function tradeId(Terms calldata p) public pure returns (bytes32) {
        return keccak256(abi.encode(p));
    }

    /// Mensagem que a testemunha assina (sha256: o OpenSSL do PHP assina sha256 direto).
    function verdictDigest(bytes32 id, uint8 verdict, bytes32 ref) public view returns (bytes32) {
        return sha256(abi.encodePacked("ZypayWitness/3", block.chainid, address(this), id, verdict, ref));
    }

    /// @notice Abre a negociação. Quem chama é sempre o mediador.
    function open(Terms calldata p, Auth calldata a) external returns (bytes32 id) {
        if (msg.sender != p.mediator) revert NotAllowed();
        if (p.mediator == address(0) || p.client == address(0) || p.mediator == p.client ||
            (p.kind != PAY && p.kind != RECEIVE) || p.amount == 0 || p.fee < minFee(p.amount) ||
            p.gas > MAX_GAS || p.advance > MAX_ADVANCE || p.reward > MAX_REWARD || p.cents == 0 ||
            p.pix == bytes32(0) || p.window < MIN_WINDOW || p.window > MAX_WINDOW || _witnesses.length == 0)
            revert Invalid();
        if (p.kind == PAY && p.advance != 0) revert Invalid();
        if (p.kind == RECEIVE && uint256(p.fee) + p.gas + p.advance + p.reward >= p.amount) revert Invalid();
        id = tradeId(p);
        Trade storage t = _trades[id];
        if (t.state != State.None) revert WrongState();
        t.mediator = p.mediator;
        t.kind = p.kind;
        t.state = State.Open;
        t.pool = uint32(_witnesses.length);
        t.opened = uint64(block.timestamp);
        t.client = p.client;
        t.payBy = uint64(block.timestamp) + p.window;
        t.openBlock = uint64(block.number);
        t.amount = p.amount;
        t.fee = p.fee;
        t.gas = p.gas;
        t.advance = p.advance;
        t.reward = p.reward;
        t.cents = p.cents;
        t.pix = p.pix;
        emit Opened(id, p.mediator, p.client, p.kind, p.amount, p.cents, p.pix, t.payBy);
        if (p.kind == PAY) _pull(p.client, uint256(p.amount) + p.fee + p.gas + p.reward, id, a);
        else {
            _pull(p.mediator, p.amount, id, a);
            _send(p.client, p.advance);
        }
    }

    /// @notice Grava a semente do sorteio (hash do bloco seguinte ao da abertura). Fica
    /// disponível por 256 blocos; complete e cancel também gravam. Qualquer um pode chamar.
    function draw(bytes32 id) public returns (bytes32) {
        Trade storage t = _trades[id];
        if (t.state == State.None) revert WrongState();
        if (t.seed == 0) {
            bytes32 h = blockhash(t.openBlock + 1);
            if (h == 0) revert NoSeed();
            t.seed = h;
        }
        return t.seed;
    }

    /// @notice Índices das testemunhas sorteadas (vazio enquanto a semente não existe).
    function witnessesOf(bytes32 id) public view returns (uint256[] memory list) {
        Trade storage t = _trades[id];
        bytes32 seed = t.seed;
        if (seed == 0 && t.state != State.None && block.number > t.openBlock + 1) seed = blockhash(t.openBlock + 1);
        if (seed == 0) return new uint256[](0);
        return _select(id, seed, t.pool, t.opened);
    }

    /// @notice Pagar PIX: conclui com a prova "feito". ref identifica o PIX na instituição
    /// (sha256 do E2E).
    function complete(bytes32 id, bytes32 ref, bytes calldata proof) external {
        Trade storage t = _trades[id];
        if (t.state != State.Open) revert WrongState();
        if (t.kind != PAY) revert NotAllowed();
        if (ref == 0 || usedRef[ref]) revert Invalid();
        usedRef[ref] = true;
        t.ref = ref;
        _credit(id, t, DONE, ref, proof);
        _done(id, t, 1, true);
    }

    /// @notice Receber PIX: devolve ao mediador com a prova "anulado", só depois do prazo.
    function cancel(bytes32 id, bytes calldata proof) external {
        Trade storage t = _trades[id];
        if (t.state != State.Open) revert WrongState();
        if (t.kind != RECEIVE) revert NotAllowed();
        if (block.timestamp <= t.payBy) revert TooEarly();
        _credit(id, t, VOID, 0, proof);
        _void(id, t, 1, true);
    }

    /// @notice Conclusão voluntária de quem perderia com ela (cliente no PAY, mediador no RECEIVE).
    function release(bytes32 id) external {
        Trade storage t = _trades[id];
        if (t.state != State.Open) revert WrongState();
        if (msg.sender != (t.kind == PAY ? t.client : t.mediator)) revert NotAllowed();
        _done(id, t, 2, false);
    }

    /// @notice Desistência de quem ganharia com a conclusão (mediador no PAY, cliente no RECEIVE).
    function abort(bytes32 id) external {
        Trade storage t = _trades[id];
        if (t.state != State.Open) revert WrongState();
        if (msg.sender != (t.kind == PAY ? t.mediator : t.client)) revert NotAllowed();
        _void(id, t, 2, false);
    }

    /// @notice Sem veredito muito depois do prazo, encerra contra o mediador (ônus da prova):
    /// PAY devolve tudo ao cliente; RECEIVE entrega o USDC ao cliente.
    function expire(bytes32 id) external {
        Trade storage t = _trades[id];
        if (t.state != State.Open) revert WrongState();
        if (t.kind == PAY) {
            if (block.timestamp <= uint256(t.payBy) + PAY_FALLBACK) revert TooEarly();
            _void(id, t, 3, false);
        } else {
            if (block.timestamp <= uint256(t.payBy) + RECEIVE_FALLBACK) revert TooEarly();
            _done(id, t, 3, false);
        }
    }

    /// @notice Envia toda a comissão acumulada para FEE_WALLET. Qualquer um pode chamar.
    function withdrawFees() external {
        uint256 value = fees;
        if (value == 0) revert Invalid();
        fees = 0;
        emit FeesWithdrawn(value);
        _send(FEE_WALLET, value);
    }

    /// @notice A testemunha saca as recompensas acumuladas.
    function withdrawRewards() external {
        uint256 value = rewards[msg.sender];
        if (value == 0) revert Invalid();
        rewards[msg.sender] = 0;
        _send(msg.sender, value);
    }

    // ------------------------------------------------------------------ interno

    function _done(bytes32 id, Trade storage t, uint8 how, bool witnessed) private {
        t.state = State.Done;
        emit Done(id, t.ref, how);
        fees += t.fee;
        uint256 reward = witnessed ? 0 : t.reward; // sem veredito, a recompensa volta a quem pagou
        if (t.kind == PAY) {
            _send(t.mediator, uint256(t.amount) + t.gas);
            _send(t.client, reward);
        } else {
            _send(t.client, uint256(t.amount) - t.fee - t.gas - t.advance - t.reward + reward);
            _send(t.mediator, t.gas);
        }
    }

    function _void(bytes32 id, Trade storage t, uint8 how, bool witnessed) private {
        t.state = State.Void;
        emit Voided(id, how);
        uint256 reward = witnessed ? 0 : t.reward;
        if (t.kind == PAY) _send(t.client, uint256(t.amount) + t.fee + t.gas + reward);
        else _send(t.mediator, uint256(t.amount) - t.advance - t.reward + reward);
    }

    /// Confere a prova (maioria das sorteadas, sem punidas) e credita a recompensa a quem assinou.
    function _credit(bytes32 id, Trade storage t, uint8 verdict, bytes32 ref, bytes calldata proof) private {
        uint256[] memory chosen = _select(id, draw(id), t.pool, t.opened);
        uint256 n = chosen.length;
        if (n == 0 || proof.length == 0 || proof.length % 64 != 0 || proof.length / 64 > n) revert BadProof();
        bytes32 d = verdictDigest(id, verdict, ref);
        address[] memory signers = new address[](proof.length / 64);
        uint256 used;
        uint256 count;
        for (uint256 k = 0; k < proof.length; k += 64) {
            bytes32 r = bytes32(proof[k:k + 32]);
            bytes32 s = bytes32(proof[k + 32:k + 64]);
            if (r == 0 || s == 0) revert BadProof();
            address a1 = ecrecover(d, 27, r, s);
            address a2 = ecrecover(d, 28, r, s);
            bool found;
            for (uint256 j = 0; j < n; ++j) {
                Witness storage w = _witnesses[chosen[j]];
                if ((w.addr == a1 || w.addr == a2) && w.addr != address(0)) {
                    if (used & (1 << j) != 0 || w.slashed) revert BadProof();
                    used |= 1 << j;
                    signers[count++] = w.addr;
                    found = true;
                    break;
                }
            }
            if (!found) revert BadProof();
        }
        if (count * 3 < n * 2) revert BadProof(); // dois terços, arredondado para cima
        uint256 share = t.reward / count;
        for (uint256 j = 0; j < count; ++j) rewards[signers[j]] += share;
        fees += t.reward - share * count;
    }

    /// Sorteio determinístico: só a semente, o tamanho do cadastro e o horário da abertura
    /// entram. Testemunhas que pediram saída ou foram punidas depois continuam no sorteio
    /// (o resultado não muda); as punidas só deixam de valer como assinatura.
    function _select(bytes32 id, bytes32 seed, uint256 pool, uint64 opened) private view returns (uint256[] memory out) {
        uint256[] memory picked = new uint256[](SAMPLE);
        uint256 n;
        for (uint256 i = 0; i < MAX_TRIES && n < SAMPLE && pool != 0; ++i) {
            uint256 index = uint256(keccak256(abi.encode(seed, id, i))) % pool;
            Witness storage w = _witnesses[index];
            if (w.activeAt > opened || (w.exitAt != 0 && w.exitAt < opened)) continue;
            bool dup;
            for (uint256 j = 0; j < n; ++j) if (picked[j] == index) { dup = true; break; }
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

    function _send(address to, uint256 value) private {
        if (value != 0 && !usdc.transfer(to, value)) revert TransferFailed();
    }
}
