-- Sign-up with a phone number only: the email address can be added later in Settings.
ALTER TABLE "User" ALTER COLUMN "email" DROP NOT NULL;
