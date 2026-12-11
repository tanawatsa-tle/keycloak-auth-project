import { defineController } from "../http/controller.js";
import * as oidc from "openid-client";

export function authController({ requireAuth, saveSession, applyTokens, userForResponse, keycloakLogoutUrl, oidcConfig, BACKEND_URL, FRONTEND_URL }) {
  const auth = defineController("Auth");

  async function startAuthorization(req, res, passwordUserId = null) {
    const microsoftSignup = req.path === "/auth/register/microsoft";
    const microsoftAuth = req.path === "/auth/login/microsoft" || microsoftSignup;
    const googleSignup = req.path === "/auth/register/google";
    const formSignup = req.path === "/auth/register";
    const registering = formSignup || googleSignup || microsoftSignup;
    const codeVerifier = oidc.randomPKCECodeVerifier();
    const codeChallenge =
      await oidc.calculatePKCECodeChallenge(codeVerifier);

    const state = oidc.randomState();
    const nonce = oidc.randomNonce();

    // Store temporary authentication data
    req.session.codeVerifier = codeVerifier;
    req.session.state = state;
    req.session.nonce = nonce;
    req.session.registering = registering;
    req.session.passwordUserId = passwordUserId;

    await saveSession(req);

    // Create Keycloak login URL
    const signupParams = googleSignup
      ? { kc_idp_hint: "google", prompt: "login" }
      : formSignup ? { prompt: "create" } : {};
    const loginUrl = oidc.buildAuthorizationUrl(oidcConfig, {
      redirect_uri: `${BACKEND_URL}/auth/callback`,
      response_type: "code",
      scope: "openid profile email",
      code_challenge: codeChallenge,
      code_challenge_method: "S256",
      state,
      nonce,
      ...signupParams,
      ...(passwordUserId && {
        kc_action: "UPDATE_PASSWORD",
        login_hint: req.session.user.username,
      }),
      ...(microsoftAuth && {
        kc_idp_hint: "microsoft",
        prompt: "select_account",
        max_age: "0",
      }),
    });

    // Redirect browser to Keycloak
    res.redirect(loginUrl.href);
  }

  auth.get([
    "/auth/login",
    "/auth/login/microsoft",
    "/auth/register",
    "/auth/register/google",
    "/auth/register/microsoft",
  ], (req, res) => startAuthorization(req, res));

  auth.get("/auth/change-password", requireAuth, (req, res) => {
    res.set("Cache-Control", "no-store");
    return startAuthorization(req, res, req.session.user.id);
  });

  auth.get("/auth/callback", async (req, res) => {
    const { codeVerifier, state, nonce, registering, passwordUserId } = req.session;

    if (!codeVerifier || !state || !nonce) {
      return res.redirect(FRONTEND_URL);
    }

    // Get callback URL
    const currentUrl = new URL(
      `${BACKEND_URL}${req.originalUrl}`
    );

    // Exchange authorization code for tokens
    const tokens = await oidc.authorizationCodeGrant(
      oidcConfig,
      currentUrl,
      {
        pkceCodeVerifier: codeVerifier,
        expectedState: state,
        expectedNonce: nonce,
      }
    );

    const claims = tokens.claims();

    if (!claims) {
      throw new Error("ID token claims not found");
    }
    const profileUrl = new URL("/profile", FRONTEND_URL).href;
    if (passwordUserId && claims.sub !== passwordUserId) {
      delete req.session.codeVerifier;
      delete req.session.state;
      delete req.session.nonce;
      delete req.session.passwordUserId;
      await saveSession(req);
      return res.redirect(profileUrl);
    }

    // Regenerate session to prevent session fixation
    await new Promise((resolve, reject) => {
      req.session.regenerate((error) => {
        if (error) reject(error);
        else resolve();
      });
    });

    if (registering) {
      return res.redirect(keycloakLogoutUrl(tokens.id_token));
    }

    await applyTokens(req.session, tokens, claims);

    await saveSession(req);

    console.log("User logged in:", req.session.user.username);

    // Let React open the dashboard for the signed-in role.
    res.redirect(passwordUserId ? profileUrl : FRONTEND_URL);
  });

  auth.post("/auth/refresh", async (req, res) => {
    res.set("Cache-Control", "no-store");
    if (!req.is("application/json")) return res.sendStatus(415);
    if (!req.session.user || !req.session.refreshToken) return res.status(401).json({ message: "Sign in again." });
    try {
      const tokens = await oidc.refreshTokenGrant(oidcConfig, req.session.refreshToken);
      await applyTokens(req.session, tokens, tokens.claims() ?? undefined);
      await saveSession(req);
      res.json({ user: userForResponse(req.session.user) });
    } catch {
      res.status(401).json({ message: "Could not refresh your session. Sign in again." });
    }
  });

  auth.get("/auth/logout", async (req, res) => {
    const idToken = req.session.idToken;
    await new Promise((resolve, reject) => {
      req.session.destroy((error) => error ? reject(error) : resolve());
    });
    res.clearCookie("keycloak.sid", {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
    });
    res.redirect(idToken ? keycloakLogoutUrl(idToken) : `${BACKEND_URL}/auth/login`);
  });

  auth.get("/auth/logout/callback", (req, res) => {
    req.session.destroy(() => {
      res.clearCookie("keycloak.sid");

      res.redirect(`${BACKEND_URL}/auth/login`);
    });
  });

  return auth;
}
