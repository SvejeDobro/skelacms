-- skelacms migration 0004
-- from: v1:sha256:4592f6a177f99ee4362d76eb06e5eea860394c2cc4846d13630e6780ed5f4060
-- to:   v1:sha256:7c031c75bb6610f17383d9c99807967b65efe6a1b6db59930fdcaa6f96354070

ALTER TABLE "content"."samples" DROP CONSTRAINT "col_m67jtviq_fld_znrdikhe_max_length_check";

ALTER TABLE "published"."samples" DROP CONSTRAINT "col_m67jtviq_fld_znrdikhe_max_length_check";

ALTER TABLE "content"."samples" ADD CONSTRAINT "col_m67jtviq_fld_znrdikhe_max_length_check" CHECK (pg_catalog.char_length("name") <= 120);

ALTER TABLE "published"."samples" ADD CONSTRAINT "col_m67jtviq_fld_znrdikhe_max_length_check" CHECK (pg_catalog.char_length("name") <= 120);

CREATE INDEX "col_m67jtviq_55f64c200854_idx" ON "content"."samples" ("kind", "count", "id");

CREATE UNIQUE INDEX "col_m67jtviq_6d777f32cbf4_key" ON "content"."samples" ("kind", "day");

CREATE INDEX "col_m67jtviq_55f64c200854_idx" ON "published"."samples" ("kind", "count", "id");

CREATE UNIQUE INDEX "col_m67jtviq_6d777f32cbf4_key" ON "published"."samples" ("kind", "day");
