-- Seed for `make migrate-check-vms`. Not app data, not a test fixture for pytest.
--
-- Rule for extending: every table the downgrade in
-- `versions/22c26237c613_init_db.py` drops must have at least one row here, or
-- that table's drop order is never exercised. Insert in FK order, which is the
-- exact reverse of the drop order.

\set motion_sealed  '11111111-1111-1111-1111-111111111111'
\set motion_open    '22222222-2222-2222-2222-222222222222'

\set user_x         'aaaaaaaa-0000-0000-0000-000000000001'
\set user_y         'aaaaaaaa-0000-0000-0000-000000000002'
\set user_erased    'aaaaaaaa-0000-0000-0000-000000000003'

\set unit_1         'bbbbbbbb-0000-0000-0000-000000000001'
\set unit_2         'bbbbbbbb-0000-0000-0000-000000000002'
\set unit_3         'bbbbbbbb-0000-0000-0000-000000000003'

\set commit_sealed  'dddddddd-0000-0000-0000-000000000001'
\set commit_open    'dddddddd-0000-0000-0000-000000000002'


INSERT INTO motion (id, threshold, quorum_basis, quorum_threshold, motion_status)
VALUES (:'motion_sealed', 0.5000, 'headcount', 0.5000, 'sealed'),
       (:'motion_open',   0.6000, 'weight',    0.5000, 'open');


INSERT INTO roster_commitment (id, motion_id, merkle_root, signature, preimage_version, anchored_tx)
VALUES (:'commit_sealed', :'motion_sealed',
        'a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1',
        'e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5', 1,
        '0xf6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6'),
       (:'commit_open', :'motion_open',
        'a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2',
        'e6e6e6e6e6e6e6e6e6e6e6e6e6e6e6e6e6e6e6e6e6e6e6e6e6e6e6e6e6e6e6e6', 1,
        '0xf7f7f7f7f7f7f7f7f7f7f7f7f7f7f7f7f7f7f7f7f7f7f7f7f7f7f7f7f7f7f7f7');


-- user_x sits on both motions, which is the shape an erasure has to clear
-- across motion boundaries. The NULL row is the post-erasure shape this
-- migration made legal.
INSERT INTO roster_entry (id, motion_id, unit_id, user_id, weight)
VALUES ('cccccccc-0000-0000-0000-000000000001', :'motion_sealed', :'unit_1', :'user_x', 2.5000),
       ('cccccccc-0000-0000-0000-000000000002', :'motion_sealed', :'unit_2', :'user_y', 1.0000),
       ('cccccccc-0000-0000-0000-000000000003', :'motion_sealed', :'unit_3', NULL,     3.0000),
       ('cccccccc-0000-0000-0000-000000000004', :'motion_open',   :'unit_1', :'user_x', 2.5000);


INSERT INTO ballot_event (id, motion_id, unit_id, choice, weight, salt, leaf_hash, cast_at)
VALUES ('eeeeeeee-0000-0000-0000-000000000001', :'motion_sealed', :'unit_1',
        'yes', 2.5000,
        'd4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4',
        'c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3',
        '2026-08-11T09:00:00Z'),
       ('eeeeeeee-0000-0000-0000-000000000002', :'motion_sealed', :'unit_2',
        'no', 1.0000,
        'd5d5d5d5d5d5d5d5d5d5d5d5d5d5d5d5d5d5d5d5d5d5d5d5d5d5d5d5d5d5d5d5',
        'c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4',
        '2026-08-11T09:05:00Z');


-- Only the sealed motion carries a decision. `decision.motion_id` is UNIQUE.
INSERT INTO decision (id, motion_id, roster_commitment_id, outcome, tally_yes, tally_no,
                      quorum_met, sealed_root, anchored_tx, sealed_at, signature, preimage_version)
VALUES ('ffffffff-0000-0000-0000-000000000001', :'motion_sealed', :'commit_sealed',
        'passed', 2.5000, 1.0000, true,
        'b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2',
        '0xf8f8f8f8f8f8f8f8f8f8f8f8f8f8f8f8f8f8f8f8f8f8f8f8f8f8f8f8f8f8f8f8',
        '2026-08-11T09:30:00Z',
        'e7e7e7e7e7e7e7e7e7e7e7e7e7e7e7e7e7e7e7e7e7e7e7e7e7e7e7e7e7e7e7e7', 1);


-- The tombstone that owns the NULL roster row above.
INSERT INTO erased_subject (subject_id, erased_at, event_id, type, schema_version)
VALUES (:'user_erased', '2026-08-11T10:00:00.000Z',
        '99999999-0000-0000-0000-000000000001', 'core.account-erased.v1', 1);
