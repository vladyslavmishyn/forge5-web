UPDATE projects
SET blurb = substr(blurb, length('Kenyon starter idea. ') + 1)
WHERE id IN (2, 3, 4, 5)
  AND blurb LIKE 'Kenyon starter idea. _%';
