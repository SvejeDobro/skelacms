-- skelacms migration 0007
-- from: v1:sha256:7c8b6171a519391ac51c6ea536d7b7978c5e2b58af32ae6f71ca90b9da06a041
-- to:   v1:sha256:36e71c8a4d22c7204a4721cc1776fa42a8b727f15afab1789a14c4e27400b288

ALTER TABLE "content"."samples" ADD COLUMN "fee" bigint;

ALTER TABLE "content"."samples" ADD COLUMN "fee_currency" text COLLATE pg_catalog."C";

ALTER TABLE "content"."samples" ADD COLUMN "price" bigint;

ALTER TABLE "content"."samples" ADD COLUMN "price_currency" text COLLATE pg_catalog."C";

ALTER TABLE "published"."samples" ADD COLUMN "fee" bigint;

ALTER TABLE "published"."samples" ADD COLUMN "fee_currency" text COLLATE pg_catalog."C";

ALTER TABLE "published"."samples" ADD COLUMN "price" bigint;

ALTER TABLE "published"."samples" ADD COLUMN "price_currency" text COLLATE pg_catalog."C";

ALTER TABLE "content"."samples" ADD CONSTRAINT "col_m67jtviq_fld_9xbushjf_currency_check" CHECK ("fee_currency" IN ('EUR', 'JPY', 'BHD'));

ALTER TABLE "content"."samples" ADD CONSTRAINT "col_m67jtviq_fld_9xbushjf_range_check" CHECK ("fee" >= -9007199254740991 AND "fee" <= 9007199254740991);

ALTER TABLE "content"."samples" ADD CONSTRAINT "col_m67jtviq_fld_9xbushjf_together_check" CHECK (("fee" IS NULL) = ("fee_currency" IS NULL));

ALTER TABLE "content"."samples" ADD CONSTRAINT "col_m67jtviq_fld_wavnfaij_currency_check" CHECK ("price_currency" IN ('EUR'));

ALTER TABLE "content"."samples" ADD CONSTRAINT "col_m67jtviq_fld_wavnfaij_range_check" CHECK ("price" >= 0 AND "price" <= 99999999);

ALTER TABLE "content"."samples" ADD CONSTRAINT "col_m67jtviq_fld_wavnfaij_together_check" CHECK (("price" IS NULL) = ("price_currency" IS NULL));

ALTER TABLE "published"."samples" ADD CONSTRAINT "col_m67jtviq_fld_9xbushjf_currency_check" CHECK ("fee_currency" IN ('EUR', 'JPY', 'BHD'));

ALTER TABLE "published"."samples" ADD CONSTRAINT "col_m67jtviq_fld_9xbushjf_range_check" CHECK ("fee" >= -9007199254740991 AND "fee" <= 9007199254740991);

ALTER TABLE "published"."samples" ADD CONSTRAINT "col_m67jtviq_fld_9xbushjf_together_check" CHECK (("fee" IS NULL) = ("fee_currency" IS NULL));

ALTER TABLE "published"."samples" ADD CONSTRAINT "col_m67jtviq_fld_wavnfaij_currency_check" CHECK ("price_currency" IN ('EUR'));

ALTER TABLE "published"."samples" ADD CONSTRAINT "col_m67jtviq_fld_wavnfaij_range_check" CHECK ("price" >= 0 AND "price" <= 99999999);

ALTER TABLE "published"."samples" ADD CONSTRAINT "col_m67jtviq_fld_wavnfaij_together_check" CHECK (("price" IS NULL) = ("price_currency" IS NULL));

CREATE INDEX "col_m67jtviq_fld_wavnfaij_asc_idx" ON "content"."samples" ("price", "id");

CREATE INDEX "col_m67jtviq_fld_wavnfaij_desc_idx" ON "content"."samples" ("price" DESC NULLS LAST, "id" DESC NULLS LAST);

CREATE INDEX "col_m67jtviq_fld_wavnfaij_asc_idx" ON "published"."samples" ("price", "id");

CREATE INDEX "col_m67jtviq_fld_wavnfaij_desc_idx" ON "published"."samples" ("price" DESC NULLS LAST, "id" DESC NULLS LAST);
