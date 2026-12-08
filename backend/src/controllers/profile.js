import { defineController } from "../http/controller.js";

export function profileController({ requireAuth, userForResponse, readAccessTokenClaims, profileOidcConfig, keycloakUsers, saveSession }) {
  const profile = defineController("Profile");

  profile.get("/api/me", (req, res) => {
    if (!req.session.user) {
      return res.status(401).json({
        authenticated: false,
        message: "Not logged in",
      });
    }

    res.json({
      authenticated: true,
      user: userForResponse(req.session.user),
    });
  });

  profile.get("/api/me/access-token", requireAuth, (req, res) => {
    res.set("Cache-Control", "no-store");
    const accessToken = req.session.accessToken;
    if (!accessToken) {
      return res.status(409).json({ message: "Sign out and sign in again to view your access token." });
    }
    const claims = readAccessTokenClaims(accessToken);
    if (claims.exp && claims.exp * 1000 <= Date.now()) {
      return res.status(409).json({ message: "Your access token expired. Sign in again for a fresh token." });
    }
    res.json({ accessToken, claims: Object.keys(claims).length ? claims : null });
  });

  profile.put("/api/me/profile", requireAuth, async (req, res) => {
    const { username, firstName, lastName } = req.body ?? {};
    if (
      typeof username !== "string" || !username.trim() || username.trim().length > 255 ||
      typeof firstName !== "string" || firstName.trim().length > 100 ||
      typeof lastName !== "string" || lastName.trim().length > 100
    ) {
      return res.status(400).json({ message: "Enter a username and names of up to 100 characters." });
    }

    if (!profileOidcConfig) {
      return res.status(503).json({ message: "Keycloak profile editing has not been configured." });
    }

    const profile = {
      username: username.trim(),
      firstName: firstName.trim(),
      lastName: lastName.trim(),
    };

    const response = await keycloakUsers(`/${encodeURIComponent(req.session.user.id)}`, {
      method: "PUT",
      body: profile,
    });

    if (response.status === 409) {
      return res.status(409).json({ message: "This username is already in use." });
    }
    if (response.status === 400) {
      return res.status(400).json({ message: "Keycloak rejected the profile. Check the username and realm profile rules." });
    }
    if (!response.ok) {
      return res.status(502).json({ message: "Keycloak could not update your profile." });
    }

    req.session.user = {
      ...req.session.user,
      ...profile,
      name: [profile.firstName, profile.lastName].filter(Boolean).join(" "),
    };
    delete req.session.profile;
    await saveSession(req);
    res.json({ user: userForResponse(req.session.user) });
  });

  return profile;
}
