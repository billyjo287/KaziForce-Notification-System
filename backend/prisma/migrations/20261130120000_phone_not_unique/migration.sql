-- One account per phone is now checked by the app (SHARED_PHONES lets a demo share one SIM).
DROP INDEX "User_phone_key";
CREATE INDEX "User_phone_idx" ON "User"("phone");
