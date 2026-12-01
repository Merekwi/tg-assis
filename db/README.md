# Database setup

Open the SQL Editor for the Neon project `ai-telegram-assistant` and execute `schema.sql`.

The application uses a single Neon database and separates tenants by `app_users.id`. Never expose the database connection string to the browser or commit it to Git.
