-- Image fingerprint used to match a new photo to a bag: base64 of little-endian float32 values.
-- NULL until computed; the Worker fills gaps in later.
ALTER TABLE photos ADD COLUMN embedding TEXT;
