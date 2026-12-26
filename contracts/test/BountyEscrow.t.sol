// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {BountyEscrow} from "../src/BountyEscrow.sol";

/// A contributor that tries to be paid twice by calling back while it receives the money.
contract Reentrant {
    BountyEscrow private escrow;
    uint256 private id;
    bytes4 public blockedBy;

    function open(BountyEscrow target) external payable {
        escrow = target;
        id = target.open{value: msg.value}("issue", address(this), block.timestamp + 1 days);
    }

    function attack() external {
        escrow.release(id, address(this), "pr");
    }

    receive() external payable {
        try escrow.release(id, address(this), "pr") {}
        catch (bytes memory reason) {
            blockedBy = bytes4(reason);
        }
        try escrow.refund(id) {
            revert("paid twice");
        } catch {}
    }
}

contract RefusesMoney {}

contract BountyEscrowTest is Test {
    BountyEscrow private escrow;
    address private funder = makeAddr("funder");
    address private maintainer = makeAddr("maintainer");
    address private contributor = makeAddr("contributor");
    address private stranger = makeAddr("stranger");
    uint256 private deadline;

    function setUp() public {
        escrow = new BountyEscrow();
        deadline = block.timestamp + 30 days;
        vm.deal(funder, 100 ether);
    }

    function _open(uint256 amount) private returns (uint256) {
        vm.prank(funder);
        return escrow.open{value: amount}("https://github.com/acme/shop/issues/12", maintainer, deadline);
    }

    function _status(uint256 id) private view returns (BountyEscrow.Status status) {
        (,,,,, status) = escrow.bounties(id);
    }

    function test_OpenLocksTheReward() public {
        vm.expectEmit();
        emit BountyEscrow.Opened(1, funder, maintainer, "https://github.com/acme/shop/issues/12", 5 ether, deadline);
        uint256 id = _open(5 ether);
        (string memory issue, address by, address chosen, uint256 amount, uint256 until, BountyEscrow.Status status) = escrow.bounties(id);
        assertEq(issue, "https://github.com/acme/shop/issues/12");
        assertEq(by, funder);
        assertEq(chosen, maintainer);
        assertEq(amount, 5 ether);
        assertEq(until, deadline);
        assertTrue(status == BountyEscrow.Status.Open);
        assertEq(address(escrow).balance, 5 ether);
    }

    function test_OpenRefusesBadTerms() public {
        vm.startPrank(funder);
        vm.expectRevert(BountyEscrow.NoReward.selector);
        escrow.open("issue", maintainer, deadline);
        vm.expectRevert(BountyEscrow.NoMaintainer.selector);
        escrow.open{value: 1}("issue", address(0), deadline);
        vm.expectRevert(BountyEscrow.BadDeadline.selector);
        escrow.open{value: 1}("issue", maintainer, block.timestamp);
        uint256 tooFar = block.timestamp + escrow.MAX_DURATION() + 1;
        vm.expectRevert(BountyEscrow.BadDeadline.selector);
        escrow.open{value: 1}("issue", maintainer, tooFar);
    }

    function test_MaintainerPaysTheContributorOnce() public {
        uint256 id = _open(5 ether);
        vm.expectEmit();
        emit BountyEscrow.Released(id, contributor, 5 ether, "https://github.com/acme/shop/pull/13");
        vm.prank(maintainer);
        escrow.release(id, contributor, "https://github.com/acme/shop/pull/13");
        assertEq(contributor.balance, 5 ether);
        assertTrue(_status(id) == BountyEscrow.Status.Paid);

        vm.startPrank(maintainer);
        vm.expectRevert(BountyEscrow.NotOpen.selector);
        escrow.release(id, contributor, "again");
        vm.warp(deadline);
        vm.expectRevert(BountyEscrow.NotOpen.selector);
        escrow.refund(id);
    }

    function test_NobodyElseCanRelease() public {
        uint256 id = _open(5 ether);
        address[3] memory others = [funder, contributor, stranger];
        for (uint256 i = 0; i < others.length; i++) {
            vm.prank(others[i]);
            vm.expectRevert(BountyEscrow.NotMaintainer.selector);
            escrow.release(id, contributor, "pr");
        }
    }

    function test_ReleaseNeedsAContributor() public {
        uint256 id = _open(5 ether);
        vm.prank(maintainer);
        vm.expectRevert(BountyEscrow.NoContributor.selector);
        escrow.release(id, address(0), "pr");
    }

    function test_AtTheDeadlineReleaseEndsAndRefundBegins() public {
        uint256 id = _open(5 ether);
        vm.warp(deadline - 1);
        vm.prank(funder);
        vm.expectRevert(BountyEscrow.DeadlineNotPassed.selector);
        escrow.refund(id);

        vm.warp(deadline);
        vm.prank(maintainer);
        vm.expectRevert(BountyEscrow.DeadlinePassed.selector);
        escrow.release(id, contributor, "pr");

        // Anyone may trigger it, and the money still only goes to the funder.
        vm.prank(stranger);
        escrow.refund(id);
        assertEq(funder.balance, 100 ether);
        assertEq(stranger.balance, 0);
        assertTrue(_status(id) == BountyEscrow.Status.Refunded);
    }

    function test_MaintainerCanDeclineEarly() public {
        uint256 id = _open(5 ether);
        vm.prank(maintainer);
        escrow.refund(id);
        assertEq(funder.balance, 100 ether);
        assertEq(maintainer.balance, 0);
    }

    function test_UnknownBountyIsNotOpen() public {
        vm.expectRevert(BountyEscrow.NotOpen.selector);
        escrow.release(99, contributor, "pr");
        vm.expectRevert(BountyEscrow.NotOpen.selector);
        escrow.refund(99);
    }

    function test_CallingBackDoesNotPayTwice() public {
        _open(5 ether);
        Reentrant attacker = new Reentrant();
        attacker.open{value: 1 ether}(escrow);
        attacker.attack();
        assertEq(address(attacker).balance, 1 ether);
        assertEq(address(escrow).balance, 5 ether);
        assertEq(attacker.blockedBy(), BountyEscrow.NotOpen.selector);
    }

    function test_AFailedPaymentLeavesTheBountyOpen() public {
        uint256 id = _open(5 ether);
        address broken = address(new RefusesMoney());
        vm.startPrank(maintainer);
        vm.expectRevert(BountyEscrow.TransferFailed.selector);
        escrow.release(id, broken, "pr");
        // The escrow itself cannot receive a payment either, so a reward cannot be stranded in it.
        vm.expectRevert(BountyEscrow.TransferFailed.selector);
        escrow.release(id, address(escrow), "pr");
        escrow.release(id, contributor, "pr");
        assertEq(contributor.balance, 5 ether);
    }

    function testFuzz_ExactlyOneSideGetsTheWholeReward(uint96 amount, uint256 duration, uint256 wait) public {
        amount = uint96(bound(amount, 1, 100 ether));
        duration = bound(duration, 1, escrow.MAX_DURATION());
        wait = bound(wait, 0, 2 * escrow.MAX_DURATION());
        vm.prank(funder);
        uint256 id = escrow.open{value: amount}("issue", maintainer, block.timestamp + duration);
        skip(wait);

        vm.prank(maintainer);
        (bool released,) = address(escrow).call(abi.encodeCall(escrow.release, (id, contributor, "pr")));
        vm.prank(stranger);
        (bool refunded,) = address(escrow).call(abi.encodeCall(escrow.refund, (id)));

        assertEq(released, wait < duration);
        assertEq(refunded, !released);
        assertEq(contributor.balance, released ? amount : 0);
        assertEq(funder.balance, released ? 100 ether - amount : 100 ether);
        assertEq(address(escrow).balance, 0);
    }
}

/// Opens, releases and refunds bounties in random order, and adds up what should be left.
contract Handler is Test {
    BountyEscrow public immutable escrow;
    uint256 public locked;

    constructor(BountyEscrow target) {
        escrow = target;
    }

    function open(uint96 amount, uint256 duration) external {
        amount = uint96(bound(amount, 1, 1000 ether));
        vm.deal(address(this), amount);
        escrow.open{value: amount}("issue", address(this), block.timestamp + bound(duration, 1, escrow.MAX_DURATION()));
        locked += amount;
    }

    function close(uint256 id, bool pay, uint256 wait) external {
        if (escrow.count() == 0) return;
        id = bound(id, 1, escrow.count());
        skip(bound(wait, 0, 30 days));
        (,,, uint256 amount, uint256 deadline, BountyEscrow.Status status) = escrow.bounties(id);
        if (status != BountyEscrow.Status.Open) return;
        if (pay && block.timestamp < deadline) escrow.release(id, address(0xBEEF), "pr");
        else escrow.refund(id);
        locked -= amount;
    }

    receive() external payable {}
}

contract BountyEscrowInvariant is Test {
    Handler private handler;

    function setUp() public {
        handler = new Handler(new BountyEscrow());
        targetContract(address(handler));
    }

    /// The escrow always holds exactly the rewards of the bounties that are still open.
    function invariant_BalanceIsTheOpenRewards() public view {
        assertEq(address(handler.escrow()).balance, handler.locked());
    }
}
