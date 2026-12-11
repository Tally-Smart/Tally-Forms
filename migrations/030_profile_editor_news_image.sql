-- 1) The manager can now add and edit an employee's personal information too (Jandre, 11 Dec 2026). The employee
--    can still edit their own at any time; whoever saves last wins. We keep who saved it last.
--    NULL / '' = saved by the employee themself (everything before this migration).
ALTER TABLE employee_profiles ADD COLUMN info_updated_by uuid REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE employee_profiles ADD COLUMN info_updated_by_name text NOT NULL DEFAULT '';

-- 2) News of the week: one optional picture per post, shrunk on the manager's device and kept here.
--    image_style: 'banner' = wide strip across the top of the post, 'picture' = shown whole under the text.
ALTER TABLE news_posts ADD COLUMN image bytea;
ALTER TABLE news_posts ADD COLUMN image_mime text;
ALTER TABLE news_posts ADD COLUMN image_style text NOT NULL DEFAULT 'picture' CHECK (image_style IN ('banner', 'picture'));
ALTER TABLE news_posts ADD COLUMN image_updated_at timestamptz;
ALTER TABLE news_posts ADD CONSTRAINT news_posts_image_mime CHECK ((image IS NULL) = (image_mime IS NULL) AND (image_mime IS NULL OR image_mime IN ('image/jpeg', 'image/png')));
