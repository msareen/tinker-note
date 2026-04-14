# Security Analysis Report: Tinker Note

> **Status: Completed** — See commit history for implementation details.

This document outlines identified security vulnerabilities and proposed mitigations for the Tinker Note repository.

## 1. Internal File Path Disclosure in API Errors ✅

### Vulnerability
Most API routes in `app/api/` use a `catch` block that returns the raw `err.message` to the client:
```typescript
const message = err instanceof Error ? err.message : 'Unknown error'
return NextResponse.json({ error: message }, { status: 500 })
```
Node.js filesystem errors (like `ENOENT`) often include the full absolute path of the file on the server.

### Risk
Attackers can discover the server's directory structure, usernames, and installation paths, which aids in crafting more targeted attacks.

### Mitigation
Sanitize error messages before returning them to the client. If the message contains a path separator (`/` or `\`), replace it with a generic "Internal server error" or scrub the base directory.

### Resolution
Added `sanitizeErrorMessage(err, baseDir?)` to `lib/fileSystem.ts`. Strips the user's vault base directory from error messages, replacing it with `~/` so users still see a meaningful relative path. Falls back to `"Internal server error"` if any other absolute path leaks through. Applied to all API routes.

---

## 2. Access to Hidden System Files

### Vulnerability
The `resolveSafePath` function in `lib/fileSystem.ts` prevents directory traversal outside the base directory but allows access to hidden files and folders (those starting with `.`).

### Risk
Users can read sensitive configuration and metadata files stored in their vault, such as:
- `.users.json`: (If accessible via a path trick) Contains user mappings.
- `.shares.json`: Contains all share tokens and file paths.
- `.blog.json`: Contains blog publication status.
- `.media.json`: Contains media metadata.

### Mitigation
Update `resolveSafePath` to throw an error if any segment of the relative path starts with a dot (except `.` and `..`).

---

## 3. Share Authorization Bypass

### Vulnerability
The `/api/share` POST/GET/DELETE endpoints use `getBlogUserBaseDir()` for all operations regardless of the authenticated user:
```typescript
const baseDir = await getBlogUserBaseDir()
const entry = await createShare(filePath, title ?? filePath, baseDir)
```

### Risk
Any authenticated user can:
1. Create a share for *any* file in the blog user's vault.
2. View existing shares in the blog user's vault.
3. Revoke shares in the blog user's vault.
Since shared tokens are accessible to anyone, this allows a user to "publish" the blog user's private notes.

### Mitigation
Endpoints should use `getUserDataDir(auth.user.email)` to ensure users only manage shares for their own files. If a user wants to share a file specifically for the "blog," they should only be able to do so if they *are* the blog user.

---

## 4. Inconsistent Path Validation in Blog APIs

### Vulnerability
While `app/api/blog/media/route.ts` has a `validateFilename` function, other blog endpoints like `app/api/blog/post/route.ts` only check for `..`:
```typescript
if (filePath.includes('..')) {
  return NextResponse.json({ error: 'Invalid path' }, { status: 400 })
}
```

### Risk
This does not prevent access to hidden files (e.g., `?path=.shares.json`). If a file is "published" (exists in `.blog.json`), it can be read, but an attacker might try to find files that shouldn't be public.

### Mitigation
Always use `resolveSafePath` and ensure it blocks hidden files for all file-reading operations.

---

## 5. Media Upload Path Injection (Theoretical)

### Vulnerability
In `app/api/media/upload/route.ts`, the filename is generated using a UUID, which is safe. However, the original filename is used for the "name" field in the metadata.

### Risk
Low, but if the display name is rendered insecurely in the UI, it could lead to XSS.

### Mitigation
Ensure all user-provided strings are sanitized before being stored in metadata or rendered in the frontend.
