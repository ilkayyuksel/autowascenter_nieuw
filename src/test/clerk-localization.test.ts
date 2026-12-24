import { describe, expect, it } from "vitest";

import { clerkLocalization } from "@/lib/clerk-localization";

/** Clerk's texts in Belgian Dutch (official nlBE) with the site's own overrides. */
describe("Clerk localization (nl-BE)", () => {
  it("is the official Belgian Dutch localization", () => {
    expect(clerkLocalization.locale).toBe("nl-BE");
  });

  it("names the site in the modal, never the Clerk application name", () => {
    const titles = [
      clerkLocalization.signIn?.start?.title,
      clerkLocalization.signIn?.start?.titleCombined,
      clerkLocalization.signIn?.start?.subtitle,
      clerkLocalization.signIn?.start?.subtitleCombined,
      clerkLocalization.signUp?.start?.title,
      clerkLocalization.signUp?.start?.subtitle,
    ];
    for (const title of titles) {
      expect(title).toBeTruthy();
      expect(title).not.toContain("{{applicationName}}");
    }
    expect(clerkLocalization.signIn?.start?.title).toBe("Inloggen bij Autowascenter");
  });

  it("has Dutch texts for sign-in, sign-up and password reset", () => {
    expect(clerkLocalization.formButtonPrimary).toBe("Doorgaan");
    expect(clerkLocalization.formFieldLabel__emailAddress).toBe("E-mailadres");
    expect(clerkLocalization.formFieldLabel__password).toBe("Wachtwoord");
    expect(clerkLocalization.formFieldAction__forgotPassword).toBe("Wachtwoord vergeten?");
    expect(clerkLocalization.signIn?.start?.actionLink).toBe("Registreren");
    expect(clerkLocalization.signUp?.start?.actionLink).toBe("Inloggen");
    expect(clerkLocalization.signIn?.resetPassword?.title).toBe("Wachtwoord resetten");
    expect(clerkLocalization.userButton?.action__signOut).toBe("Uitloggen");
  });

  it("keeps password errors explicit (too short, incorrect, leaked)", () => {
    const errors = clerkLocalization.unstable__errors ?? {};
    expect(errors.form_password_length_too_short).toContain("minstens 8 tekens");
    expect(errors.form_password_incorrect).toBeTruthy();
    expect(errors.form_password_pwned).toMatch(/datalek/);
    expect(errors.form_password_untrusted__sign_in).toMatch(/gelekt/);
    expect(errors.too_many_requests).toMatch(/Te veel pogingen/);
  });
});
