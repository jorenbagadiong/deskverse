-- DV-007B1: Relay publishing foundation (mock-first). Scheduled never means
-- Published, and nothing here ever records a real publication: every row is
-- a DEMO row for a simulated channel ('mock' is the only allowed channel mode).
--
-- 1. A pin key on tempo_schedules, so a publication can only reference its
--    own schedule's video and platform. It contains the primary key, so
--    every existing row already satisfies it.
ALTER TABLE "tempo_schedules"
ADD CONSTRAINT "tempo_schedules_relay_pin_unique" UNIQUE ("id", "deliverable_id", "platform");

--> statement-breakpoint
CREATE TABLE "relay_post_texts" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "deliverable_id" uuid NOT NULL,
  "platform" text NOT NULL,
  "version" integer NOT NULL,
  "body" text NOT NULL,
  "checksum" text NOT NULL,
  "disclosure" text NOT NULL,
  "request_id" uuid NOT NULL,
  "request_hash" text NOT NULL,
  "created_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
  CONSTRAINT "relay_post_texts_request_id_unique" UNIQUE ("request_id"),
  CONSTRAINT "relay_post_texts_version_unique" UNIQUE ("deliverable_id", "platform", "version"),
  CONSTRAINT "relay_post_texts_pin_unique" UNIQUE (
    "id",
    "deliverable_id",
    "platform",
    "version",
    "checksum"
  ),
  CONSTRAINT "relay_post_texts_platform_check" CHECK (
    "relay_post_texts"."platform" IN ('tiktok', 'youtube_shorts', 'instagram_reels')
  ),
  CONSTRAINT "relay_post_texts_version_check" CHECK ("relay_post_texts"."version" >= 1),
  CONSTRAINT "relay_post_texts_body_check" CHECK (
    char_length("relay_post_texts"."body") BETWEEN 1 AND 5000
    AND "relay_post_texts"."body" = btrim("relay_post_texts"."body")
  ),
  CONSTRAINT "relay_post_texts_hash_check" CHECK (
    "relay_post_texts"."checksum" ~ '^[0-9a-f]{64}$'
    AND "relay_post_texts"."request_hash" ~ '^[0-9a-f]{64}$'
  ),
  CONSTRAINT "relay_post_texts_disclosure_check" CHECK (
    char_length("relay_post_texts"."disclosure") BETWEEN 1 AND 40
  )
);

--> statement-breakpoint
CREATE TABLE "relay_publication_events" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "publication_id" uuid NOT NULL,
  "revision" integer NOT NULL,
  "kind" text NOT NULL,
  "reason" text,
  "simulation_ref" text,
  "details" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "request_id" uuid,
  "request_hash" text,
  "created_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
  CONSTRAINT "relay_publication_events_request_id_unique" UNIQUE ("request_id"),
  CONSTRAINT "relay_publication_events_revision_unique" UNIQUE ("publication_id", "revision"),
  CONSTRAINT "relay_publication_events_kind_check" CHECK (
    "relay_publication_events"."kind" IN (
      'prepared',
      'exported',
      'simulated',
      'needs_attention'
    )
  ),
  CONSTRAINT "relay_publication_events_reason_check" CHECK (
    (
      "relay_publication_events"."kind" = 'needs_attention'
    ) = ("relay_publication_events"."reason" IS NOT NULL)
  ),
  CONSTRAINT "relay_publication_events_simulation_check" CHECK (
    ("relay_publication_events"."kind" = 'simulated') = (
      "relay_publication_events"."simulation_ref" IS NOT NULL
    )
  ),
  CONSTRAINT "relay_publication_events_request_check" CHECK (
    ("relay_publication_events"."request_id" IS NULL) = ("relay_publication_events"."request_hash" IS NULL)
    AND (
      "relay_publication_events"."request_hash" IS NULL
      OR "relay_publication_events"."request_hash" ~ '^[0-9a-f]{64}$'
    )
    AND (
      (
        "relay_publication_events"."kind" IN ('prepared', 'exported', 'simulated')
      ) = (
        "relay_publication_events"."request_id" IS NOT NULL
      )
    )
  ),
  CONSTRAINT "relay_publication_events_details_check" CHECK (
    jsonb_typeof("relay_publication_events"."details") = 'object'
    AND pg_column_size("relay_publication_events"."details") <= 8192
  )
);

--> statement-breakpoint
CREATE TABLE "relay_publications" (
  "id" uuid PRIMARY KEY NOT NULL,
  "schedule_id" uuid NOT NULL,
  "schedule_revision" integer NOT NULL,
  "ticket_id" uuid NOT NULL,
  "product_id" uuid NOT NULL,
  "deliverable_id" uuid NOT NULL,
  "deliverable_version" integer NOT NULL,
  "deliverable_sha256" text NOT NULL,
  "review_id" uuid NOT NULL,
  "review_version" integer NOT NULL,
  "review_checksum" text NOT NULL,
  "decision_id" uuid NOT NULL,
  "platform" text NOT NULL,
  "scheduled_at" timestamp with time zone NOT NULL,
  "channel_id" text NOT NULL,
  "channel_mode" text NOT NULL,
  "is_demo" boolean NOT NULL,
  "post_text_id" uuid NOT NULL,
  "post_text_version" integer NOT NULL,
  "post_text_checksum" text NOT NULL,
  "affiliate_url" text NOT NULL,
  "package_sha256" text NOT NULL,
  "package_bytes" bigint NOT NULL,
  "status" text NOT NULL,
  "attention_reason" text,
  "simulation_ref" text,
  "revision" integer DEFAULT 1 NOT NULL,
  "created_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
  CONSTRAINT "relay_publications_simulation_ref_unique" UNIQUE ("simulation_ref"),
  CONSTRAINT "relay_publications_platform_check" CHECK (
    "relay_publications"."platform" IN ('tiktok', 'youtube_shorts', 'instagram_reels')
  ),
  CONSTRAINT "relay_publications_channel_check" CHECK (
    "relay_publications"."channel_mode" = 'mock'
    AND "relay_publications"."is_demo" = ("relay_publications"."channel_mode" = 'mock')
    AND "relay_publications"."channel_id" ~ '^demo-[a-z0-9-]{1,40}$'
  ),
  CONSTRAINT "relay_publications_status_check" CHECK (
    "relay_publications"."status" IN (
      'prepared',
      'exported',
      'simulated',
      'needs_attention'
    )
  ),
  CONSTRAINT "relay_publications_attention_check" CHECK (
    ("relay_publications"."status" = 'needs_attention') = (
      "relay_publications"."attention_reason" IS NOT NULL
    )
    AND (
      "relay_publications"."attention_reason" IS NULL
      OR "relay_publications"."attention_reason" IN (
        'schedule_changed',
        'schedule_invalidated',
        'schedule_cancelled',
        'schedule_superseded',
        'approval_changed',
        'not_eligible',
        'media_mismatch',
        'package_mismatch'
      )
    )
  ),
  CONSTRAINT "relay_publications_simulation_check" CHECK (
    ("relay_publications"."status" = 'simulated') = ("relay_publications"."simulation_ref" IS NOT NULL)
    AND (
      "relay_publications"."simulation_ref" IS NULL
      OR (
        "relay_publications"."is_demo"
        AND "relay_publications"."simulation_ref" ~ '^DEMO-SIM-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      )
    )
  ),
  CONSTRAINT "relay_publications_hash_check" CHECK (
    "relay_publications"."deliverable_sha256" ~ '^[0-9a-f]{64}$'
    AND "relay_publications"."package_sha256" ~ '^[0-9a-f]{64}$'
    AND "relay_publications"."post_text_checksum" ~ '^[0-9a-f]{64}$'
  ),
  CONSTRAINT "relay_publications_url_check" CHECK (
    "relay_publications"."affiliate_url" ~ '^https?://'
    AND char_length("relay_publications"."affiliate_url") <= 2048
  ),
  CONSTRAINT "relay_publications_revision_check" CHECK (
    "relay_publications"."revision" >= 1
    AND "relay_publications"."schedule_revision" >= 1
    AND "relay_publications"."package_bytes" > 0
  )
);

--> statement-breakpoint
ALTER TABLE "relay_post_texts"
ADD CONSTRAINT "relay_post_texts_deliverable_id_pixel_deliverables_id_fk" FOREIGN KEY ("deliverable_id") REFERENCES "public"."pixel_deliverables" ("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

--> statement-breakpoint
ALTER TABLE "relay_publication_events"
ADD CONSTRAINT "relay_publication_events_publication_id_relay_publications_id_fk" FOREIGN KEY ("publication_id") REFERENCES "public"."relay_publications" ("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

--> statement-breakpoint
ALTER TABLE "relay_publications"
ADD CONSTRAINT "relay_publications_schedule_pin_fk" FOREIGN KEY ("schedule_id", "deliverable_id", "platform") REFERENCES "public"."tempo_schedules" ("id", "deliverable_id", "platform") ON DELETE RESTRICT ON UPDATE NO ACTION;

--> statement-breakpoint
ALTER TABLE "relay_publications"
ADD CONSTRAINT "relay_publications_review_pin_fk" FOREIGN KEY (
  "review_id",
  "ticket_id",
  "product_id",
  "deliverable_id",
  "deliverable_version",
  "deliverable_sha256",
  "review_version",
  "review_checksum"
) REFERENCES "public"."vera_reviews" (
  "id",
  "ticket_id",
  "product_id",
  "deliverable_id",
  "deliverable_version",
  "deliverable_sha256",
  "review_version",
  "checksum"
) ON DELETE RESTRICT ON UPDATE NO ACTION;

--> statement-breakpoint
ALTER TABLE "relay_publications"
ADD CONSTRAINT "relay_publications_decision_pin_fk" FOREIGN KEY (
  "decision_id",
  "deliverable_id",
  "review_id",
  "review_version",
  "review_checksum",
  "deliverable_sha256"
) REFERENCES "public"."approval_decisions" (
  "id",
  "deliverable_id",
  "review_id",
  "review_version",
  "review_checksum",
  "deliverable_sha256"
) ON DELETE RESTRICT ON UPDATE NO ACTION;

--> statement-breakpoint
ALTER TABLE "relay_publications"
ADD CONSTRAINT "relay_publications_post_text_pin_fk" FOREIGN KEY (
  "post_text_id",
  "deliverable_id",
  "platform",
  "post_text_version",
  "post_text_checksum"
) REFERENCES "public"."relay_post_texts" (
  "id",
  "deliverable_id",
  "platform",
  "version",
  "checksum"
) ON DELETE RESTRICT ON UPDATE NO ACTION;

--> statement-breakpoint
CREATE UNIQUE INDEX "relay_publications_open_unique" ON "relay_publications" USING btree ("schedule_id")
WHERE
  "relay_publications"."status" IN ('prepared', 'exported');

--> statement-breakpoint
CREATE UNIQUE INDEX "relay_publications_simulated_unique" ON "relay_publications" USING btree ("schedule_id")
WHERE
  "relay_publications"."status" = 'simulated';

--> statement-breakpoint
CREATE INDEX "relay_publications_schedule_idx" ON "relay_publications" USING btree ("schedule_id", "created_at");

--> statement-breakpoint
-- 2. Post texts and publication events are append-only; publications are
--    never deleted.
CREATE TRIGGER relay_post_texts_immutable
BEFORE UPDATE OR DELETE ON relay_post_texts FOR EACH ROW
EXECUTE FUNCTION deskverse_refuse_change ();

--> statement-breakpoint
CREATE TRIGGER relay_post_texts_no_truncate
BEFORE TRUNCATE ON relay_post_texts FOR EACH STATEMENT
EXECUTE FUNCTION deskverse_refuse_change ();

--> statement-breakpoint
CREATE TRIGGER relay_publication_events_immutable
BEFORE UPDATE OR DELETE ON relay_publication_events FOR EACH ROW
EXECUTE FUNCTION deskverse_refuse_change ();

--> statement-breakpoint
CREATE TRIGGER relay_publication_events_no_truncate
BEFORE TRUNCATE ON relay_publication_events FOR EACH STATEMENT
EXECUTE FUNCTION deskverse_refuse_change ();

--> statement-breakpoint
CREATE TRIGGER relay_publications_no_delete
BEFORE DELETE ON relay_publications FOR EACH ROW
EXECUTE FUNCTION deskverse_refuse_change ();

--> statement-breakpoint
CREATE TRIGGER relay_publications_no_truncate
BEFORE TRUNCATE ON relay_publications FOR EACH STATEMENT
EXECUTE FUNCTION deskverse_refuse_change ();

--> statement-breakpoint
-- 3. Post-text versions count up by one per video and platform.
CREATE FUNCTION deskverse_relay_post_text_guard () RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.version <> 1 + coalesce((SELECT max(version) FROM relay_post_texts WHERE deliverable_id = NEW.deliverable_id AND platform = NEW.platform), 0) THEN
    RAISE EXCEPTION 'Post-text versions must advance by one' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$$;

--> statement-breakpoint
CREATE TRIGGER relay_post_texts_guard
BEFORE INSERT ON relay_post_texts FOR EACH ROW
EXECUTE FUNCTION deskverse_relay_post_text_guard ();

--> statement-breakpoint
-- 4. Publications: created only against an active, valid schedule at its
--    current revision and current approval; pins are immutable; status
--    moves only forward (prepared -> exported -> simulated, or to
--    needs_attention), and simulated and needs_attention are final, so a
--    flagged package never becomes valid again (not even if inputs revert).
CREATE FUNCTION deskverse_relay_publication_guard () RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  s tempo_schedules%ROWTYPE;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'prepared' OR NEW.revision <> 1 THEN
      RAISE EXCEPTION 'A publication must start prepared at revision 1' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    SELECT * INTO s FROM tempo_schedules WHERE id = NEW.schedule_id;
    IF s.status <> 'scheduled' OR s.invalidated_at IS NOT NULL OR s.revision <> NEW.schedule_revision THEN
      RAISE EXCEPTION 'A package needs an active, valid schedule at its current revision' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF (s.decision_id, s.review_id, s.review_version, s.review_checksum, s.deliverable_version, s.deliverable_sha256, s.scheduled_at, s.ticket_id, s.product_id)
      IS DISTINCT FROM (NEW.decision_id, NEW.review_id, NEW.review_version, NEW.review_checksum, NEW.deliverable_version, NEW.deliverable_sha256, NEW.scheduled_at, NEW.ticket_id, NEW.product_id) THEN
      RAISE EXCEPTION 'A package must pin exactly what its schedule pins' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM approval_decisions a
      WHERE a.id = NEW.decision_id AND a.deliverable_id = NEW.deliverable_id AND a.kind = 'approved'
        AND NOT EXISTS (SELECT 1 FROM approval_decisions n WHERE n.deliverable_id = a.deliverable_id AND n.previous_id = a.id)
    ) THEN
      RAISE EXCEPTION 'A package must pin the current approval of its video' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF (NEW.id, NEW.schedule_id, NEW.schedule_revision, NEW.ticket_id, NEW.product_id, NEW.deliverable_id, NEW.deliverable_version, NEW.deliverable_sha256,
      NEW.review_id, NEW.review_version, NEW.review_checksum, NEW.decision_id, NEW.platform, NEW.scheduled_at, NEW.channel_id, NEW.channel_mode, NEW.is_demo,
      NEW.post_text_id, NEW.post_text_version, NEW.post_text_checksum, NEW.affiliate_url, NEW.package_sha256, NEW.package_bytes, NEW.created_at)
    IS DISTINCT FROM (OLD.id, OLD.schedule_id, OLD.schedule_revision, OLD.ticket_id, OLD.product_id, OLD.deliverable_id, OLD.deliverable_version, OLD.deliverable_sha256,
      OLD.review_id, OLD.review_version, OLD.review_checksum, OLD.decision_id, OLD.platform, OLD.scheduled_at, OLD.channel_id, OLD.channel_mode, OLD.is_demo,
      OLD.post_text_id, OLD.post_text_version, OLD.post_text_checksum, OLD.affiliate_url, OLD.package_sha256, OLD.package_bytes, OLD.created_at) THEN
    RAISE EXCEPTION 'A package''s pins, channel and classification are immutable' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.revision <> OLD.revision + 1 THEN
    RAISE EXCEPTION 'Every publication change must advance its revision by one' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NOT (
    (OLD.status = 'prepared' AND NEW.status IN ('exported', 'needs_attention'))
    OR (OLD.status = 'exported' AND NEW.status IN ('exported', 'simulated', 'needs_attention'))
  ) THEN
    RAISE EXCEPTION 'Publication status can''t change from % to %', OLD.status, NEW.status USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  NEW.updated_at := clock_timestamp();
  RETURN NEW;
END;
$$;

--> statement-breakpoint
CREATE TRIGGER relay_publications_guard
BEFORE INSERT OR UPDATE ON relay_publications FOR EACH ROW
EXECUTE FUNCTION deskverse_relay_publication_guard ();

--> statement-breakpoint
-- 5. Every publication revision has exactly one history event (at commit).
CREATE FUNCTION deskverse_relay_history_guard () RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM relay_publication_events e WHERE e.publication_id = NEW.id AND e.revision = NEW.revision AND e.kind = CASE WHEN NEW.status = 'needs_attention' THEN 'needs_attention' ELSE NEW.status END) THEN
    RAISE EXCEPTION 'Publication revision % has no matching history event', NEW.revision USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NULL;
END;
$$;

--> statement-breakpoint
CREATE CONSTRAINT TRIGGER relay_publications_history
AFTER INSERT OR UPDATE ON relay_publications
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
EXECUTE FUNCTION deskverse_relay_history_guard ();

--> statement-breakpoint
-- 6. Tempo -> Relay: any change to a schedule (reschedule, reconfirmation,
--    invalidation, cancellation, supersession) advances its revision; every
--    open package of that schedule is then permanently Needs Attention, in
--    the same transaction. Lock order: schedule row, then relay rows (Relay
--    writers lock the schedule row first too).
CREATE FUNCTION deskverse_relay_on_schedule () RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  p_reason text := CASE
    WHEN NEW.status = 'cancelled' THEN 'schedule_cancelled'
    WHEN NEW.status = 'superseded' THEN 'schedule_superseded'
    WHEN NEW.invalidated_at IS NOT NULL THEN 'schedule_invalidated'
    ELSE 'schedule_changed'
  END;
BEGIN
  WITH hit AS (
    UPDATE relay_publications p
       SET status = 'needs_attention', attention_reason = p_reason, revision = p.revision + 1
     WHERE p.schedule_id = NEW.id AND p.status IN ('prepared', 'exported')
    RETURNING p.id, p.revision
  )
  INSERT INTO relay_publication_events (publication_id, revision, kind, reason, details)
  SELECT hit.id, hit.revision, 'needs_attention', p_reason,
         jsonb_build_object('source', 'tempo_schedules', 'scheduleRevision', NEW.revision)
    FROM hit;
  RETURN NULL;
END;
$$;

--> statement-breakpoint
CREATE TRIGGER relay_on_schedule_change
AFTER UPDATE ON tempo_schedules FOR EACH ROW WHEN (NEW.revision IS DISTINCT FROM OLD.revision)
EXECUTE FUNCTION deskverse_relay_on_schedule ();
