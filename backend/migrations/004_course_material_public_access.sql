-- Restrict uploaded course material to enrolled learners unless an administrator
-- explicitly makes the attachment public. Existing courses remain restricted.
ALTER TABLE courses ADD COLUMN IF NOT EXISTS is_material_public TINYINT(1) NOT NULL DEFAULT 0;
