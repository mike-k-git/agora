// SPDX-License-Identifier: MIT
pragma solidity >=0.8.35 <0.9.0;

import {Test} from "forge-std/Test.sol";
import {Anchors, Kind, Unauthorized, AlreadyAnchored, InvalidRoot} from "../src/Anchors.sol";

contract AnchorsTest is Test {
    Anchors anchors;

    address attacker = makeAddr("Attacker");
    bytes32 motionId = hex"77ee48aa79f0441c87dfb985ac8a5ca0";
    bytes32 rootCommitment = hex"3af5489bd3594362a85699b75c56f31c";
    bytes32 sealedRoot = hex"a9635535c6044783a2a5435acaf84e4a";

    function setUp() public {
        anchors = new Anchors();
    }

    function test_WriterCanCommit() public {
        anchors.commit(motionId, Kind.RosterCommitment, rootCommitment);

        assertEq(anchors.commitments(motionId, Kind.RosterCommitment), rootCommitment);
    }

    function test_RevertWhen_CallerIsNotWriterAndSlotIsTaken() public {
        anchors.commit(motionId, Kind.RosterCommitment, rootCommitment);
        assertEq(anchors.commitments(motionId, Kind.RosterCommitment), rootCommitment);

        vm.prank(attacker);
        vm.expectRevert(Unauthorized.selector);
        anchors.commit(motionId, Kind.RosterCommitment, rootCommitment);
    }

    function test_RevertWhen_CallerIsNotWriter() public {
        vm.prank(attacker);
        vm.expectRevert(Unauthorized.selector);
        anchors.commit(motionId, Kind.RosterCommitment, rootCommitment);

        assertEq(anchors.commitments(motionId, Kind.RosterCommitment), bytes32(0));
    }

    function test_RevertWhen_SlotAlreadyAnchored() public {
        anchors.commit(motionId, Kind.RosterCommitment, rootCommitment);
        vm.expectRevert(AlreadyAnchored.selector);
        anchors.commit(motionId, Kind.RosterCommitment, rootCommitment);
        assertEq(anchors.commitments(motionId, Kind.RosterCommitment), rootCommitment);
    }

    function test_KindsAreIndependent() public {
        anchors.commit(motionId, Kind.RosterCommitment, rootCommitment);
        anchors.commit(motionId, Kind.SealedRoot, sealedRoot);

        assertEq(anchors.commitments(motionId, Kind.RosterCommitment), rootCommitment);
        assertEq(anchors.commitments(motionId, Kind.SealedRoot), sealedRoot);
    }

    function test_WriterIsDeployer() public view {
        assertEq(anchors.writer(), address(this));
    }

    function test_RevertWhen_RootIsZero() public {
        vm.expectRevert(InvalidRoot.selector);
        anchors.commit(motionId, Kind.RosterCommitment, bytes32(0));

        assertEq(anchors.commitments(motionId, Kind.RosterCommitment), bytes32(0));
    }

    function testFuzz_RevertWhen_CallerIsNotWriter(address caller) public {
        vm.assume(caller != anchors.writer());
        vm.prank(caller);
        vm.expectRevert(Unauthorized.selector);
        anchors.commit(motionId, Kind.RosterCommitment, rootCommitment);
    }
}
