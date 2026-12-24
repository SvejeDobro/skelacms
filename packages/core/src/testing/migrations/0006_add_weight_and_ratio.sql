-- skelacms migration 0006
-- from: v1:sha256:07981f5943e996de1a01d95978abffced32e851b7db1a9fa2a6ded702a82baf6
-- to:   v1:sha256:7c8b6171a519391ac51c6ea536d7b7978c5e2b58af32ae6f71ca90b9da06a041

ALTER TABLE "content"."samples" ADD COLUMN "ratio" numeric(38,10);

ALTER TABLE "content"."samples" ADD COLUMN "weight" numeric(6,2);

ALTER TABLE "published"."samples" ADD COLUMN "ratio" numeric(38,10);

ALTER TABLE "published"."samples" ADD COLUMN "weight" numeric(6,2);

ALTER TABLE "content"."samples" ADD CONSTRAINT "col_m67jtviq_fld_5bs44hx6_range_check" CHECK ("weight" >= '-1.50'::numeric AND "weight" <= '9999.99'::numeric);

ALTER TABLE "published"."samples" ADD CONSTRAINT "col_m67jtviq_fld_5bs44hx6_range_check" CHECK ("weight" >= '-1.50'::numeric AND "weight" <= '9999.99'::numeric);

CREATE INDEX "col_m67jtviq_fld_5bs44hx6_asc_idx" ON "content"."samples" ("weight", "id");

CREATE INDEX "col_m67jtviq_fld_5bs44hx6_desc_idx" ON "content"."samples" ("weight" DESC NULLS LAST, "id" DESC NULLS LAST);

CREATE INDEX "col_m67jtviq_fld_5bs44hx6_asc_idx" ON "published"."samples" ("weight", "id");

CREATE INDEX "col_m67jtviq_fld_5bs44hx6_desc_idx" ON "published"."samples" ("weight" DESC NULLS LAST, "id" DESC NULLS LAST);
