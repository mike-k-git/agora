pragma solidity ^0.8.35;

enum Kind {RosterCommitment, SealedRoot }

contract Anchors {
  mapping (bytes32 => mapping(Kind => bytes32)) public commitments;
  event Committed(bytes32 indexed subjectId, Kind kind, bytes32 rootHash, uint256 timestamp);

  function commit(bytes32 subjectId, Kind kind, bytes32 rootHash) external {
    require(commitments[subjectId][kind] == bytes32(0), "already anchored");
    commitments[subjectId][kind] = rootHash;
    emit Committed(subjectId, kind, rootHash, block.timestamp);
  }
}

