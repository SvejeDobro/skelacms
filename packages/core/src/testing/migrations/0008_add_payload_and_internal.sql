-- skelacms migration 0008
-- from: v1:sha256:36e71c8a4d22c7204a4721cc1776fa42a8b727f15afab1789a14c4e27400b288
-- to:   v1:sha256:4660dfa080f7276458fa1fe80fb2a2570208b2825354022ce9b372820b9f7c33

ALTER TABLE "content"."samples" ADD COLUMN "internal" jsonb;

ALTER TABLE "content"."samples" ADD COLUMN "payload" jsonb;

ALTER TABLE "published"."samples" ADD COLUMN "payload" jsonb;

ALTER TABLE "content"."samples" ADD CONSTRAINT "col_m67jtviq_fld_nppt2tsb_top_check" CHECK (pg_catalog.jsonb_typeof("payload") IN ('array', 'object'));

ALTER TABLE "content"."samples" ADD CONSTRAINT "col_m67jtviq_fld_sea4tnfb_top_check" CHECK (pg_catalog.jsonb_typeof("internal") IN ('array', 'object'));

ALTER TABLE "published"."samples" ADD CONSTRAINT "col_m67jtviq_fld_nppt2tsb_top_check" CHECK (pg_catalog.jsonb_typeof("payload") IN ('array', 'object'));
