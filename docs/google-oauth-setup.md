# Google Cloud Console Setup

This guide explains how to set up Google OAuth 2.0 credentials for the Not Viewer application. This is a manual step required for authentication to work.

## Prerequisites
- A Google Cloud account.
- Access to the [Google Cloud Console](https://console.cloud.google.com/).

## Step-by-Step Instructions

1. **Create a Project:**
   - If you don't have one, create a new project in the Google Cloud Console.

2. **Configure OAuth Consent Screen:**
   - Go to **APIs & Services > OAuth consent screen**.
   - Choose **External** (unless you are part of an organization) and click **Create**.
   - Fill in the required application information (App name, user support email, developer contact info).
   - Add the `.../auth/userinfo.email` and `.../auth/userinfo.profile` scopes.

3. **Create Credentials:**
   - Go to **APIs & Services > Credentials**.
   - Click **Create Credentials** and select **OAuth client ID**.
   - Select **Web application** as the Application type.
   - Name it (e.g., "Not Viewer").

4. **Set Authorized JavaScript origins:**
   - Add your development URL: `http://localhost:3000`
   - Add your production URL: `https://<your-pi-name>.tail1234.ts.net` (Replace with your actual Tailscale or domain URL).

5. **Set Authorized redirect URIs:**
   - Add your development callback: `http://localhost:3000/api/auth/callback/google`
   - Add your production callback: `https://<your-pi-name>.tail1234.ts.net/api/auth/callback/google`

6. **Retrieve Credentials:**
   - Once created, you will see your **Client ID** and **Client Secret**.
   - Copy these values.

7. **Configure Environment Variables:**
   - Open (or create) `.env.local` in your project root.
   - Add the following variables:
     ```env
     GOOGLE_CLIENT_ID=your_client_id_here
     GOOGLE_CLIENT_SECRET=your_client_secret_here
     NEXTAUTH_SECRET=a_random_string_for_session_encryption
     NEXTAUTH_URL=http://localhost:3000 # Use production URL in production
     ```

## Adding Allowed Users
The application restricts access to specific Google accounts.
- In `.env.local`, add the `ALLOWED_USERS` variable with a comma-separated list of emails:
  ```env
  ALLOWED_USERS=your-email@gmail.com,another-user@gmail.com
  ```
