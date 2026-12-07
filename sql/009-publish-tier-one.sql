-- Publish only the supported Stage 1-1 through 1-10 campaign.
START TRANSACTION;
UPDATE stages SET publish_status = 'ACTIVE'
WHERE tier = 1 AND id BETWEEN 1 AND 10 AND publish_status = 'DRAFT';
COMMIT;
