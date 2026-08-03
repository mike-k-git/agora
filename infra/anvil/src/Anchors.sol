// SPDX-License-Identifier: MIT
pragma solidity >=0.8.35 <0.9.0;

enum Kind {
    RosterCommitment,
    SealedRoot
}

error Unauthorized();
error AlreadyAnchored();
error InvalidRoot();

contract Anchors {
    address public immutable writer;
    mapping(bytes32 => mapping(Kind => bytes32)) public commitments;
    event Committed(bytes32 indexed subjectId, Kind kind, bytes32 rootHash, uint256 timestamp);

    constructor() {
        writer = msg.sender;
    }

    function commit(bytes32 subjectId, Kind kind, bytes32 rootHash) external {
        if (msg.sender != writer) revert Unauthorized();
        if (rootHash == bytes32(0)) revert InvalidRoot();
        if (commitments[subjectId][kind] != bytes32(0)) revert AlreadyAnchored();
        commitments[subjectId][kind] = rootHash;
        emit Committed(subjectId, kind, rootHash, block.timestamp);
    }
}

