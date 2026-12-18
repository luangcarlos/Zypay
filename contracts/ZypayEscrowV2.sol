// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

interface IERC20 {
    function transfer(address to, uint256 amount) external returns (bool);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
}

/// @title Zypay escrow v2 com caução do mediador e contestação com prazo
/// @notice Versão 2. Mudanças em relação à v1 (0x4a323aeb706846798f871f722af222a34775ac0a):
/// - Toda contestação tem prazo (disputeWindow). Vencido o prazo sem acordo, qualquer um chama
///   expire() e tudo volta a quem travou: o USDC e a comissão ao seller, a caução ao mediador.
/// - Receber PIX automático: o mediador que vende pode contestar direto do estado Funded depois
///   do prazo do PIX ("PIX não recebido"), sem esperar o cliente marcar pago. Se o PIX cair
///   durante a contestação, ele libera sem perder a caução.
/// - O identificador da negociação é derivado de (salt, seller, buyer): ninguém de fora consegue
///   ocupar o mesmo identificador antes do mediador.
/// Contrato imutável, sem dono, sem pausa, sem atualização e sem função de saque
/// administrativo. O USDC só sai pelas regras abaixo. Ninguém (nem o Zypay) tem chave
/// que movimente o saldo do contrato.
///
/// Papéis em cada negociação:
/// - seller: quem trava o USDC da negociação.
/// - buyer: quem paga o PIX (ou paga um PIX em nome do seller) e recebe o USDC.
/// - mediator: o nó do Mercado. É sempre o seller (Receber PIX) ou o buyer (Pagar PIX)
///   e trava a caução (bond), que perde para o outro lado se não cumprir o prazo.
///
/// Fluxo: Open (só caução, aguardando o seller) -> Funded -> Paid -> Released.
/// Saídas: cancel (buyer desiste), reclaim (buyer não marcou pago no prazo),
/// claim (seller não liberou nem contestou no prazo), dispute + concessão ou settle.
contract ZypayEscrowV2 {
    IERC20 public immutable usdc;
    address public constant FEE_WALLET = 0x2994468a60f4843986bc0c7C604d2478aD7bDB46;
    uint256 public constant FEE_BPS = 50; // 0,5%
    uint64 public constant MIN_WINDOW = 10 minutes;
    uint64 public constant MAX_WINDOW = 7 days;
    uint256 public constant MAX_ADVANCE = 50_000; // 0,05 USDC para o gás de quem não tem saldo
    uint64 public constant MIN_DISPUTE = 1 hours;
    uint64 public constant MAX_DISPUTE = 7 days;

    enum State { None, Open, Funded, Paid, Disputed, Released, Refunded, Settled }
    enum Action { MarkPaid, Release, Cancel, Dispute }

    struct Trade {
        address seller;
        address buyer;
        bool sellerIsMediator;
        State state;
        uint128 amount;   // USDC que o buyer recebe, incluindo o adiantamento já entregue
        uint128 fee;      // comissão para FEE_WALLET
        uint128 bond;     // caução do mediador
        uint128 advance;  // parte de amount entregue ao buyer na abertura (gás)
        uint64 payWindow;
        uint64 releaseWindow;
        uint64 payBy;
        uint64 releaseBy;
        uint64 disputeWindow;
        uint64 resolveBy;  // fim da contestação; depois disso, expire() devolve tudo
        bool unpaid;       // contestação aberta pelo mediador vendedor: PIX não recebido no prazo
    }

    mapping(bytes32 => Trade) private _trades;

    /// @notice Termos e estado de uma negociação (15 palavras de 32 bytes, na ordem do struct).
    function trades(bytes32 id) external view returns (Trade memory) {
        return _trades[id];
    }

    event Opened(bytes32 indexed id, address indexed seller, address indexed buyer, bool sellerIsMediator,
        uint256 amount, uint256 fee, uint256 bond, uint256 advance);
    event Funded(bytes32 indexed id, uint64 payBy);
    event MarkedPaid(bytes32 indexed id, uint64 releaseBy);
    event Disputed(bytes32 indexed id);
    event Released(bytes32 indexed id, uint256 toBuyer, uint256 bondToBuyer);
    event Refunded(bytes32 indexed id, uint256 toSeller, uint256 bondToSeller);
    event Settled(bytes32 indexed id, uint256 toSeller, uint256 toBuyer);
    event Expired(bytes32 indexed id);

    error Invalid();
    error WrongState();
    error NotAllowed();
    error TooEarly();
    error TooLate();
    error TransferFailed();

    constructor(IERC20 token) {
        if (address(token) == address(0)) revert Invalid();
        usdc = token;
    }

    function minFee(uint256 amount) public pure returns (uint256) {
        return (amount * FEE_BPS + 9_999) / 10_000;
    }

    function tradeId(bytes32 salt, address seller, address buyer) public pure returns (bytes32) {
        return keccak256(abi.encode(salt, seller, buyer));
    }

    /// @notice Abre a negociação. Quem chama é o mediador (seller ou buyer).
    /// Se o mediador é o seller, trava USDC, comissão e caução numa só transação.
    /// Se o mediador é o buyer, trava só a caução e espera o seller chamar fund().
    /// Os termos vão num struct estático: a codificação é a mesma dos parâmetros em sequência.
    struct Terms {
        address seller;
        address buyer;
        uint128 amount;
        uint128 fee;
        uint128 bond;
        uint128 advance;
        uint64 payWindow;
        uint64 releaseWindow;
        uint64 disputeWindow;
    }

    function open(bytes32 salt, Terms calldata p) external returns (bytes32 id) {
        id = tradeId(salt, p.seller, p.buyer);
        if (_trades[id].state != State.None) revert WrongState();
        if (p.disputeWindow < MIN_DISPUTE || p.disputeWindow > MAX_DISPUTE) revert Invalid();
        _open(id, p);
    }

    function _open(bytes32 id, Terms calldata p) private {
        address seller = p.seller;
        address buyer = p.buyer;
        uint128 amount = p.amount;
        uint128 fee = p.fee;
        uint128 advance = p.advance;
        if (seller == address(0) || buyer == address(0) || seller == buyer || amount == 0 ||
            fee < minFee(amount) || p.payWindow < MIN_WINDOW || p.payWindow > MAX_WINDOW ||
            p.releaseWindow < MIN_WINDOW || p.releaseWindow > MAX_WINDOW || advance > MAX_ADVANCE || advance >= amount)
            revert Invalid();
        bool sellerIsMediator = msg.sender == seller;
        if (!sellerIsMediator && msg.sender != buyer) revert NotAllowed();
        if (!sellerIsMediator && advance != 0) revert Invalid();
        Trade storage t = _trades[id];
        t.seller = seller;
        t.buyer = buyer;
        t.sellerIsMediator = sellerIsMediator;
        t.amount = amount;
        t.fee = fee;
        t.bond = p.bond;
        t.advance = advance;
        t.payWindow = p.payWindow;
        t.releaseWindow = p.releaseWindow;
        t.disputeWindow = p.disputeWindow;
        emit Opened(id, seller, buyer, sellerIsMediator, amount, fee, p.bond, advance);
        if (sellerIsMediator) {
            _fund(id, t);
            _pull(seller, uint256(amount) + fee + p.bond);
            if (advance != 0) _send(buyer, advance);
        } else {
            t.state = State.Open;
            _pull(buyer, p.bond);
        }
    }

    /// @notice O seller (cliente do Pagar PIX) trava o USDC depois de ver a caução do mediador.
    function fund(bytes32 id) external {
        Trade storage t = _trades[id];
        if (t.state != State.Open) revert WrongState();
        if (msg.sender != t.seller) revert NotAllowed();
        _fund(id, t);
        _pull(t.seller, uint256(t.amount) + t.fee);
    }

    /// @notice Executa uma ação de quem chama, ou de quem assinou (qualquer nó pode retransmitir).
    function act(bytes32 id, Action action, bytes calldata signature) external {
        Trade storage t = _trades[id];
        address who = signature.length == 0 ? msg.sender : _signer(actionDigest(id, action), signature);
        if (action == Action.MarkPaid) {
            if (who != t.buyer) revert NotAllowed();
            if (t.state != State.Funded) revert WrongState();
            if (block.timestamp > t.payBy) revert TooLate();
            t.state = State.Paid;
            t.releaseBy = uint64(block.timestamp) + t.releaseWindow;
            emit MarkedPaid(id, t.releaseBy);
        } else if (action == Action.Release) {
            if (who != t.seller) revert NotAllowed();
            State s = t.state;
            if (s != State.Funded && s != State.Paid && s != State.Disputed) revert WrongState();
            // O mediador que vende e só entrega depois do prazo, ou depois de contestar um "pago" do
            // cliente, perde a caução. Se ele mesmo contestou por PIX não recebido e o PIX caiu
            // depois, libera sem multa.
            bool late = t.sellerIsMediator && ((s == State.Disputed && !t.unpaid) || (s == State.Paid && block.timestamp > t.releaseBy));
            _release(id, t, late);
        } else if (action == Action.Cancel) {
            if (who != t.buyer) revert NotAllowed();
            State s = t.state;
            if (s == State.Open) {
                t.state = State.Refunded;
                emit Refunded(id, 0, 0);
                _send(t.buyer, t.bond);
                return;
            }
            if (s != State.Funded && s != State.Paid && s != State.Disputed) revert WrongState();
            // O mediador que compra e desiste depois de marcar pago, ou fora do prazo, perde a caução.
            bool late = !t.sellerIsMediator && (s != State.Funded || block.timestamp > t.payBy);
            _refund(id, t, late);
        } else {
            if (who != t.seller) revert NotAllowed();
            if (t.state == State.Paid) {
                if (block.timestamp > t.releaseBy) revert TooLate();
            } else if (t.state == State.Funded && t.sellerIsMediator) {
                // Receber PIX: o mediador conferiu a instituição e o PIX não chegou no prazo.
                if (block.timestamp <= t.payBy) revert TooEarly();
                t.unpaid = true;
            } else revert WrongState();
            t.state = State.Disputed;
            t.resolveBy = uint64(block.timestamp) + t.disputeWindow;
            emit Disputed(id);
        }
    }

    /// @notice Contestação vencida sem acordo: tudo volta a quem travou. O USDC e a comissão
    /// voltam ao seller e a caução volta ao mediador. Ninguém é multado.
    function expire(bytes32 id) external {
        Trade storage t = _trades[id];
        if (t.state != State.Disputed) revert WrongState();
        if (block.timestamp <= t.resolveBy) revert TooEarly();
        emit Expired(id);
        _refund(id, t, false);
    }

    /// @notice O buyer não marcou pagamento no prazo: o USDC volta ao seller.
    /// Se o buyer era o mediador (não pagou o PIX), a caução vai para o seller.
    function reclaim(bytes32 id) external {
        Trade storage t = _trades[id];
        if (t.state != State.Funded) revert WrongState();
        if (block.timestamp <= t.payBy) revert TooEarly();
        _refund(id, t, !t.sellerIsMediator);
    }

    /// @notice O seller não liberou nem contestou no prazo: o USDC vai ao buyer.
    /// Se o seller era o mediador, a caução também vai ao buyer.
    function claim(bytes32 id) external {
        Trade storage t = _trades[id];
        if (t.state != State.Paid) revert WrongState();
        if (block.timestamp <= t.releaseBy) revert TooEarly();
        _release(id, t, t.sellerIsMediator);
    }

    /// @notice Acordo entre as duas partes, a qualquer momento depois do depósito.
    /// Divide tudo o que está travado (USDC, comissão e caução); a comissão não é cobrada.
    function settle(bytes32 id, uint256 toSeller, bytes calldata sellerSig, bytes calldata buyerSig) external {
        Trade storage t = _trades[id];
        State s = t.state;
        if (s != State.Funded && s != State.Paid && s != State.Disputed) revert WrongState();
        uint256 pot = uint256(t.amount) - t.advance + t.fee + t.bond;
        if (toSeller > pot) revert Invalid();
        bytes32 d = settleDigest(id, toSeller);
        if (_signer(d, sellerSig) != t.seller || _signer(d, buyerSig) != t.buyer) revert NotAllowed();
        t.state = State.Settled;
        emit Settled(id, toSeller, pot - toSeller);
        if (toSeller != 0) _send(t.seller, toSeller);
        if (pot != toSeller) _send(t.buyer, pot - toSeller);
    }

    function actionDigest(bytes32 id, Action action) public view returns (bytes32) {
        return _eth(keccak256(abi.encode("ZypayEscrow/1/act", block.chainid, address(this), id, uint8(action))));
    }

    function settleDigest(bytes32 id, uint256 toSeller) public view returns (bytes32) {
        return _eth(keccak256(abi.encode("ZypayEscrow/1/settle", block.chainid, address(this), id, toSeller)));
    }

    function _fund(bytes32 id, Trade storage t) private {
        t.state = State.Funded;
        t.payBy = uint64(block.timestamp) + t.payWindow;
        emit Funded(id, t.payBy);
    }

    function _release(bytes32 id, Trade storage t, bool bondToBuyer) private {
        t.state = State.Released;
        uint256 toBuyer = uint256(t.amount) - t.advance;
        emit Released(id, toBuyer, bondToBuyer ? t.bond : 0);
        address mediator = t.sellerIsMediator ? t.seller : t.buyer;
        if (bondToBuyer) toBuyer += t.bond;
        else if (t.bond != 0) _send(mediator, t.bond);
        _send(t.buyer, toBuyer);
        _send(FEE_WALLET, t.fee);
    }

    function _refund(bytes32 id, Trade storage t, bool bondToSeller) private {
        t.state = State.Refunded;
        uint256 toSeller = uint256(t.amount) - t.advance + t.fee;
        emit Refunded(id, toSeller, bondToSeller ? t.bond : 0);
        address mediator = t.sellerIsMediator ? t.seller : t.buyer;
        if (bondToSeller || mediator == t.seller) toSeller += t.bond;
        else if (t.bond != 0) _send(mediator, t.bond);
        _send(t.seller, toSeller);
    }

    function _pull(address from, uint256 value) private {
        if (value != 0 && !usdc.transferFrom(from, address(this), value)) revert TransferFailed();
    }

    function _send(address to, uint256 value) private {
        if (value != 0 && !usdc.transfer(to, value)) revert TransferFailed();
    }

    function _eth(bytes32 h) private pure returns (bytes32) {
        return keccak256(abi.encodePacked("\x19Ethereum Signed Message:\n32", h));
    }

    function _signer(bytes32 digest, bytes calldata sig) private pure returns (address) {
        if (sig.length != 65) revert Invalid();
        bytes32 r = bytes32(sig[0:32]);
        bytes32 s = bytes32(sig[32:64]);
        uint8 v = uint8(sig[64]);
        if (v < 27) v += 27;
        // Rejeita assinaturas maleáveis (s na metade alta da curva).
        if (uint256(s) > 0x7FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF5D576E7357A4501DDFE92F46681B20A0 || (v != 27 && v != 28))
            revert Invalid();
        address a = ecrecover(digest, v, r, s);
        if (a == address(0)) revert Invalid();
        return a;
    }
}
