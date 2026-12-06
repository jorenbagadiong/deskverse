-- DV-007B3: Relay history and recovery (mock-first; still no real
-- publishing). Applies on top of 0010 and rewrites no existing row: it adds
-- one table, widens CHECK constraints (every existing row already
-- satisfies them) and replaces two trigger functions.
--
-- 1. relay_publication_log: an append-only log of things that happen to a
--    package WITHOUT changing its status or revision (failed simulation
--    attempts, package rebuilds). relay_publication_events keeps exactly
--    one event per revision; this table never touches that rule.
-- 2. Status `retracted` (final) and event kind `retracted`, which carries
--    the owner's reason and a request ID; attention reason
--    `package_unrecoverable` (a rebuild that couldn't reproduce the bytes).
-- 3. A retracted package that had been simulated keeps its DEMO-SIM
--    reference, so it can be labelled as a retracted simulation.
CREATE TABLE "relay_publication_log" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "publication_id" uuid NOT NULL,
  "kind" text NOT NULL,
  "code" text NOT NULL,
  "message" text NOT NULL,
  "details" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "request_id" uuid,
  "request_hash" text,
  "created_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
  CONSTRAINT "relay_publication_log_request_id_unique" UNIQUE ("request_id"),
  CONSTRAINT "relay_publication_log_kind_check" CHECK (
    "relay_publication_log"."kind" IN (
      'simulation_failed',
      'package_rebuilt',
      'package_rebuild_failed'
    )
  ),
  CONSTRAINT "relay_publication_log_code_check" CHECK (
    "relay_publication_log"."code" ~ '^[a-z][a-z0-9_-]{0,63}$'
  ),
  CONSTRAINT "relay_publication_log_message_check" CHECK (
    char_length("relay_publication_log"."message") BETWEEN 1 AND 500
  ),
  CONSTRAINT "relay_publication_log_request_check" CHECK (
    ("relay_publication_log"."request_id" IS NULL) = ("relay_publication_log"."request_hash" IS NULL)
    AND (
      "relay_publication_log"."request_hash" IS NULL
      OR "relay_publication_log"."request_hash" ~ '^[0-9a-f]{64}$'
    )
    AND (
      "relay_publication_log"."kind" <> 'simulation_failed'
      OR "relay_publication_log"."request_id" IS NOT NULL
    )
  ),
  CONSTRAINT "relay_publication_log_details_check" CHECK (
    jsonb_typeof("relay_publication_log"."details") = 'object'
    AND pg_column_size("relay_publication_log"."details") <= 8192
  )
);

--> statement-breakpoint
ALTER TABLE "relay_publication_events"
DROP CONSTRAINT "relay_publication_events_kind_check";

--> statement-breakpoint
ALTER TABLE "relay_publication_events"
DROP CONSTRAINT "relay_publication_events_reason_check";

--> statement-breakpoint
ALTER TABLE "relay_publication_events"
DROP CONSTRAINT "relay_publication_events_request_check";

--> statement-breakpoint
ALTER TABLE "relay_publications"
DROP CONSTRAINT "relay_publications_status_check";

--> statement-breakpoint
ALTER TABLE "relay_publications"
DROP CONSTRAINT "relay_publications_attention_check";

--> statement-breakpoint
ALTER TABLE "relay_publications"
DROP CONSTRAINT "relay_publications_simulation_check";

--> statement-breakpoint
ALTER TABLE "relay_publication_log"
ADD CONSTRAINT "relay_publication_log_publication_id_relay_publications_id_fk" FOREIGN KEY ("publication_id") REFERENCES "public"."relay_publications" ("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

--> statement-breakpoint
CREATE INDEX "relay_publication_log_publication_idx" ON "relay_publication_log" USING btree ("publication_id", "created_at");

--> statement-breakpoint
ALTER TABLE "relay_publication_events"
ADD CONSTRAINT "relay_publication_events_kind_check" CHECK (
  "relay_publication_events"."kind" IN (
    'prepared',
    'exported',
    'simulated',
    'needs_attention',
    'retracted'
  )
);

--> statement-breakpoint
ALTER TABLE "relay_publication_events"
ADD CONSTRAINT "relay_publication_events_reason_check" CHECK (
  (
    "relay_publication_events"."kind" IN ('needs_attention', 'retracted')
  ) = ("relay_publication_events"."reason" IS NOT NULL)
  AND (
    "relay_publication_events"."kind" <> 'retracted'
    OR char_length("relay_publication_events"."reason") BETWEEN 1 AND 500
  )
);

--> statement-breakpoint
ALTER TABLE "relay_publication_events"
ADD CONSTRAINT "relay_publication_events_request_check" CHECK (
  ("relay_publication_events"."request_id" IS NULL) = ("relay_publication_events"."request_hash" IS NULL)
  AND (
    "relay_publication_events"."request_hash" IS NULL
    OR "relay_publication_events"."request_hash" ~ '^[0-9a-f]{64}$'
  )
  AND (
    (
      "relay_publication_events"."kind" IN ('prepared', 'exported', 'simulated', 'retracted')
    ) = (
      "relay_publication_events"."request_id" IS NOT NULL
    )
  )
);

--> statement-breakpoint
ALTER TABLE "relay_publications"
ADD CONSTRAINT "relay_publications_status_check" CHECK (
  "relay_publications"."status" IN (
    'prepared',
    'exported',
    'simulated',
    'needs_attention',
    'retracted'
  )
);

--> statement-breakpoint
ALTER TABLE "relay_publications"
ADD CONSTRAINT "relay_publications_attention_check" CHECK (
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
      'package_mismatch',
      'package_unrecoverable'
    )
  )
);

--> statement-breakpoint
ALTER TABLE "relay_publications"
ADD CONSTRAINT "relay_publications_simulation_check" CHECK (
  (
    "relay_publications"."status" <> 'simulated'
    OR "relay_publications"."simulation_ref" IS NOT NULL
  )
  AND (
    "relay_publications"."simulation_ref" IS NULL
    OR (
      "relay_publications"."status" IN ('simulated', 'retracted')
      AND "relay_publications"."is_demo"
      AND "relay_publications"."simulation_ref" ~ '^DEMO-SIM-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    )
  )
);

--> statement-breakpoint
-- 4. The log is append-only, like the events table.
CREATE TRIGGER relay_publication_log_immutable
BEFORE UPDATE OR DELETE ON relay_publication_log FOR EACH ROW
EXECUTE FUNCTION deskverse_refuse_change ();

--> statement-breakpoint
CREATE TRIGGER relay_publication_log_no_truncate
BEFORE TRUNCATE ON relay_publication_log FOR EACH STATEMENT
EXECUTE FUNCTION deskverse_refuse_change ();

--> statement-breakpoint
-- 5. Publication guard: same pins and revision rules as 0010. Status still
--    moves only forward; `retracted` is allowed from prepared, exported and
--    simulated, and (like needs_attention) is final. A simulation reference
--    can only appear together with the `simulated` status and never changes.
CREATE OR REPLACE FUNCTION deskverse_relay_publication_guard () RETURNS trigger LANGUAGE plpgsql AS $$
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
    (OLD.status = 'prepared' AND NEW.status IN ('exported', 'needs_attention', 'retracted'))
    OR (OLD.status = 'exported' AND NEW.status IN ('exported', 'simulated', 'needs_attention', 'retracted'))
    OR (OLD.status = 'simulated' AND NEW.status = 'retracted')
  ) THEN
    RAISE EXCEPTION 'Publication status can''t change from % to %', OLD.status, NEW.status USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.simulation_ref IS DISTINCT FROM OLD.simulation_ref AND NEW.status <> 'simulated' THEN
    RAISE EXCEPTION 'A simulation reference can only be set when a package is simulated' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  NEW.updated_at := clock_timestamp();
  RETURN NEW;
END;
$$;

--> statement-breakpoint
-- 6. History guard: every publication revision still has exactly one
--    matching event; the status-to-kind mapping is now explicit, and an
--    unknown status fails closed.
CREATE OR REPLACE FUNCTION deskverse_relay_history_guard () RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM relay_publication_events e
     WHERE e.publication_id = NEW.id AND e.revision = NEW.revision
       AND e.kind = CASE NEW.status
         WHEN 'prepared' THEN 'prepared'
         WHEN 'exported' THEN 'exported'
         WHEN 'simulated' THEN 'simulated'
         WHEN 'needs_attention' THEN 'needs_attention'
         WHEN 'retracted' THEN 'retracted'
       END
  ) THEN
    RAISE EXCEPTION 'Publication revision % has no matching history event', NEW.revision USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NULL;
END;
$$;

--> statement-breakpoint
-- 7. Tempo -> Relay is unchanged (deskverse_relay_on_schedule): it only
--    touches prepared and exported packages, so retracted, simulated and
--    needs_attention packages are never moved by a schedule change.
COMMENT ON TABLE "relay_publication_log" IS 'Relay append-only log: failed simulation attempts and package rebuilds (DV-007B3). Never changes a package''s status or revision.';
