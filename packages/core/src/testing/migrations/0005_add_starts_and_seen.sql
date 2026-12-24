-- skelacms migration 0005
-- from: v1:sha256:7c031c75bb6610f17383d9c99807967b65efe6a1b6db59930fdcaa6f96354070
-- to:   v1:sha256:07981f5943e996de1a01d95978abffced32e851b7db1a9fa2a6ded702a82baf6

ALTER TABLE "content"."samples" ADD COLUMN "seen" timestamp(3) with time zone;

ALTER TABLE "content"."samples" ADD COLUMN "starts" timestamp(3) with time zone;

ALTER TABLE "published"."samples" ADD COLUMN "seen" timestamp(3) with time zone;

ALTER TABLE "published"."samples" ADD COLUMN "starts" timestamp(3) with time zone;

ALTER TABLE "content"."samples" ADD CONSTRAINT "col_m67jtviq_fld_wgv5mx2s_range_check" CHECK ("starts" >= '2000-01-01 00:00:00.000+00'::timestamptz AND "starts" <= '2099-12-31 23:59:59.999+00'::timestamptz);

ALTER TABLE "published"."samples" ADD CONSTRAINT "col_m67jtviq_fld_wgv5mx2s_range_check" CHECK ("starts" >= '2000-01-01 00:00:00.000+00'::timestamptz AND "starts" <= '2099-12-31 23:59:59.999+00'::timestamptz);

CREATE INDEX "col_m67jtviq_fld_wgv5mx2s_asc_idx" ON "content"."samples" ("starts", "id");

CREATE INDEX "col_m67jtviq_fld_wgv5mx2s_desc_idx" ON "content"."samples" ("starts" DESC NULLS LAST, "id" DESC NULLS LAST);

CREATE INDEX "col_m67jtviq_fld_wgv5mx2s_asc_idx" ON "published"."samples" ("starts", "id");

CREATE INDEX "col_m67jtviq_fld_wgv5mx2s_desc_idx" ON "published"."samples" ("starts" DESC NULLS LAST, "id" DESC NULLS LAST);
