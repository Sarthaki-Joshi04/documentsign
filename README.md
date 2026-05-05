# Document Signature App

Full-stack DocuSign-style web app built from the provided project brief.

## Features

- JWT-style local authentication
- PDF upload and protected document listing
- Click-to-place signature coordinates over the PDF preview
- Tokenized public signing links at `/sign/:token`
- Sign or reject lifecycle: `draft`, `pending`, `signed`, `rejected`
- IP, user-agent, timestamp, and action audit trail
- Completion certificate generation for finalized documents
- Local JSON database and local PDF storage for development

## Run Locally

Open two terminals from this folder:

```bash
npm run start:api
npm run dev:web
```

Then open:

```text
http://127.0.0.1:5174
```

The API runs on:

```text
http://localhost:8081
```

## API Endpoints

- `POST /api/auth/register`
- `POST /api/auth/login`
- `GET /api/docs`
- `POST /api/docs/upload`
- `GET /api/docs/:id`
- `POST /api/signatures`
- `GET /api/signatures/public/:token`
- `POST /api/signatures/public/:token/sign`
- `POST /api/signatures/public/:token/reject`
- `POST /api/signatures/finalize`

PDF files, completion certificates, and the JSON database are stored under `api/storage`.
