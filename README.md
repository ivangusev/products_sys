# 3D Factory Product Management System

An internal dashboard for preparing WooCommerce listings. Editors can turn supplier photos into product galleries, generate Hebrew descriptions with OpenAI, and send reviewed listings to a connected store.

## Run locally

Use Node.js 22 LTS with npm and a running MariaDB server. Run these commands from the project root in PowerShell.

```powershell
npm ci
Copy-Item .env.example .env
```

If you already have a `.env` file, skip the copy step. Set `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, and `DB_NAME` to match your MariaDB instance. The example host is specific to OSPanel. For a local server, try `127.0.0.1`.

```powershell
npm run db:migrate
npm run dev
```

The migration creates the database if needed and applies pending schema changes. The database user needs permission to perform those operations.

Open [localhost:3000](http://localhost:3000).

## Prepare your first listing

1. Open **System Settings**, enter your OpenAI API key, and select **Base64** for local image uploads. The app stores the key in MariaDB.
2. In **WooCommerce**, add your store and test the connection.
3. Create a product and upload supplier photos. Run product research to generate short and long Hebrew descriptions.
4. Review the descriptions and photos. You can enhance supplier photos and generate additional marketing images.
5. Star at least one image for the final gallery, choose the destination store, and send the listing. Delivery requires both descriptions and at least one selected image.

Each supplier photo processed during enhancement incurs a separate image generation charge. Set `ENRICH_MAX_GENERATED=0` in `.env` to disable additional marketing images. This setting leaves supplier photo enhancement enabled.

For **Image URL** mode, set `APP_URL` to a public URL where OpenAI can fetch files under `/uploads/`. Keep **Base64** selected if the app is only reachable on your local network.

## Development

The React frontend and Express server use TypeScript. Vite serves the frontend during development.

| Command | Purpose |
| --- | --- |
| `npm test` | Run tests for product state, supplier filenames, delivery, and deals |
| `npm run lint` | Check TypeScript types |
| `npm run build` | Build the frontend and server into `dist/` |
| `npm start` | Start the built server with `NODE_ENV` set to `production` in your environment |
