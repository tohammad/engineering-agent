// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/// @title Bug bounty escrow
/// @notice Holds a reward for fixing an issue. The maintainer the funder chose pays it to whoever fixed it. If that has not
/// happened by the deadline, the funder gets it back.
/// @dev No owner, no fee, no upgrade: nobody can change the rules or take the money once a bounty is open.
contract BountyEscrow {
    enum Status {
        None,
        Open,
        Paid,
        Refunded
    }

    struct Bounty {
        string issue;
        address funder;
        address maintainer;
        uint256 amount;
        uint256 deadline;
        Status status;
    }

    /// @notice A longer deadline is refused, so a mistyped date cannot lock the reward for years.
    uint256 public constant MAX_DURATION = 365 days;

    uint256 public count;
    mapping(uint256 id => Bounty) public bounties;

    event Opened(uint256 indexed id, address indexed funder, address indexed maintainer, string issue, uint256 amount, uint256 deadline);
    event Released(uint256 indexed id, address indexed contributor, uint256 amount, string pullRequest);
    event Refunded(uint256 indexed id, address indexed funder, uint256 amount);

    error NoReward();
    error NoMaintainer();
    error BadDeadline();
    error NoContributor();
    error NotOpen();
    error NotMaintainer();
    error DeadlinePassed();
    error DeadlineNotPassed();
    error TransferFailed();

    /// @notice Locks the sent amount as the reward for an issue.
    /// @param issue Link to the issue.
    /// @param maintainer The only address that can release the reward.
    /// @param deadline Unix time in seconds, after which the funder can have the reward back.
    function open(string calldata issue, address maintainer, uint256 deadline) external payable returns (uint256 id) {
        if (msg.value == 0) revert NoReward();
        if (maintainer == address(0)) revert NoMaintainer();
        if (deadline <= block.timestamp || deadline > block.timestamp + MAX_DURATION) revert BadDeadline();

        id = ++count;
        bounties[id] = Bounty(issue, msg.sender, maintainer, msg.value, deadline, Status.Open);
        emit Opened(id, msg.sender, maintainer, issue, msg.value, deadline);
    }

    /// @notice Pays the reward to the contributor. Only the maintainer, and only before the deadline.
    /// @param pullRequest Link to the fix, kept in the event as the public reason for the payment.
    function release(uint256 id, address contributor, string calldata pullRequest) external {
        Bounty storage bounty = bounties[id];
        if (bounty.status != Status.Open) revert NotOpen();
        if (msg.sender != bounty.maintainer) revert NotMaintainer();
        if (block.timestamp >= bounty.deadline) revert DeadlinePassed();
        if (contributor == address(0)) revert NoContributor();

        bounty.status = Status.Paid;
        emit Released(id, contributor, bounty.amount, pullRequest);
        _send(contributor, bounty.amount);
    }

    /// @notice Returns the reward to the funder. Anyone may call it after the deadline; the maintainer may at any time, to decline.
    function refund(uint256 id) external {
        Bounty storage bounty = bounties[id];
        if (bounty.status != Status.Open) revert NotOpen();
        if (block.timestamp < bounty.deadline && msg.sender != bounty.maintainer) revert DeadlineNotPassed();

        bounty.status = Status.Refunded;
        emit Refunded(id, bounty.funder, bounty.amount);
        _send(bounty.funder, bounty.amount);
    }

    /// @dev Always the last step, after the status has changed, so a receiver that calls back finds the bounty closed.
    function _send(address to, uint256 amount) private {
        (bool sent,) = to.call{value: amount}("");
        if (!sent) revert TransferFailed();
    }
}
