# User Configuration (.users.json)

The Not Viewer application uses a central `.users.json` file to map user identities (from Google OAuth) to their respective data directories on the server.

## Location
The file must be located in the root of your `ORGANIZER_DIR`.
Example: if `ORGANIZER_DIR=/path/to/data`, the file is at `/path/to/data/.users.json`.

## Structure
The file is a JSON object where each key is a unique identifier (like a Telegram ID or any unique string), and the value is an object containing user details.

```json
{
  "5906770418": {
    "folderName": "manasvi",
    "displayName": "Manasvi",
    "telegramFirstName": "Manasvi",
    "email": "manasvi.sareen@gmail.com",
    "registeredAt": "2026-03-23T17:57:21.190Z"
  }
}
```

### Fields
- `folderName`: (Required) The name of the subdirectory within `ORGANIZER_DIR` where this user's files are stored.
- `email`: (Required) The email address associated with the user's Google account. This is used for authentication mapping.
- `displayName`: (Optional) The name shown in the UI.
- `registeredAt`: (Optional) ISO timestamp of when the user was added.

## How it works
When a user logs in via Google:
1. The system checks if their email is in the `ALLOWED_USERS` environment variable.
2. If allowed, the system looks up the user's email in `.users.json`.
3. The `folderName` is used to resolve the path to their markdown files.

## Setup Script
You can use the provided setup script to initialize or add users to this file:
```bash
node scripts/init-users.js
```
