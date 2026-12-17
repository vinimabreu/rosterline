-- A publication records what staff were shown, and the application may only add to that
-- record. Deleting a group or a location would cascade into it, and the application never
-- deletes either, so it loses the right to.
revoke delete on organizations, locations from rosterline_app;
