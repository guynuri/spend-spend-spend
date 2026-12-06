-- Premium Express (Isracard's American Express company) is now a known card issuer (D-R36). Bank charges already
-- stored under that name become card charges, unless the user categorized, split or unlinked them; the next card
-- refresh links them to a card account.
UPDATE transactions SET kind = 'card_lump'
 WHERE kind = 'normal' AND amount_minor < 0 AND has_splits = 0 AND category_id IS NULL AND card_account_id IS NULL
   AND (description_norm LIKE '%פרימיום אקספרס%' OR description_norm LIKE '%premium express%')
   AND account_id IN (SELECT id FROM accounts WHERE type <> 'credit_card');
