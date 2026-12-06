-- A split line may count on another date than its transaction (D-R36): the part of a card charge that no
-- known purchase explains belongs to the month of those purchases (the billing cycle), not to the day the
-- bank charged the card. NULL = the transaction's date, as before. The next card refresh after this migration
-- re-dates every linked charge's unexplained part, so past months' totals move by that part (on purpose: those
-- amounts were spent in the earlier month).
ALTER TABLE transaction_splits ADD COLUMN date TEXT;

DROP VIEW v_lines;
CREATE VIEW v_lines AS
SELECT t.household_id, t.id AS tx_id, NULL AS split_id, t.account_id, t.date, t.amount_minor,
       COALESCE(pc.parent_id, t.category_id) AS category_id, t.category_id AS sub_category_id, t.kind, t.recurring_id, t.planned_id
  FROM transactions t LEFT JOIN categories pc ON pc.id = t.category_id AND pc.household_id = t.household_id
 WHERE t.has_splits = 0
UNION ALL
SELECT t.household_id, t.id, s.id, t.account_id, COALESCE(s.date, t.date), s.amount_minor,
       COALESCE(pc.parent_id, s.category_id), s.category_id, t.kind, t.recurring_id, t.planned_id
  FROM transaction_splits s JOIN transactions t ON t.id = s.transaction_id AND t.household_id = s.household_id
  LEFT JOIN categories pc ON pc.id = s.category_id AND pc.household_id = s.household_id;
