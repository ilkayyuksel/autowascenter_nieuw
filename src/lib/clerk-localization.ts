import { nlBE } from "@clerk/localizations/nl-BE";

/**
 * Clerk's texts in Belgian Dutch (official `nlBE` of @clerk/localizations), plus a few overrides:
 * - every title names the site, not the Clerk application ("Autowascenter Development" in dev);
 * - messages that `nlBE` leaves in English for the flows this site uses (sign-in, sign-up,
 *   password reset, the user menu) get a Dutch text. Security errors keep their meaning: a leaked
 *   or untrusted password is still refused and still said so.
 * Clerk keeps validating every password itself; this file only changes wording.
 */
const site = "Autowascenter";

export const clerkLocalization = {
  ...nlBE,
  signIn: {
    ...nlBE.signIn,
    start: {
      ...nlBE.signIn?.start,
      title: `Inloggen bij ${site}`,
      titleCombined: `Inloggen of registreren bij ${site}`,
      subtitle: "Welkom terug. Meld je aan om verder te gaan.",
      subtitleCombined: "Vul je e-mailadres in om verder te gaan.",
    },
    passwordCompromised: {
      ...nlBE.signIn?.passwordCompromised,
      title: "Wachtwoord gelekt",
    },
    passwordUntrusted: {
      ...nlBE.signIn?.passwordUntrusted,
      title: "Wachtwoord niet vertrouwd",
    },
  },
  signUp: {
    ...nlBE.signUp,
    start: {
      ...nlBE.signUp?.start,
      title: `Registreren bij ${site}`,
      subtitle: "Maak een account aan met je e-mailadres.",
    },
  },
  userButton: {
    ...nlBE.userButton,
    action__openUserMenu: "Gebruikersmenu openen",
    action__closeUserMenu: "Gebruikersmenu sluiten",
  },
  unstable__errors: {
    ...nlBE.unstable__errors,
    form_password_length_too_short: "Je wachtwoord is te kort. Gebruik minstens 8 tekens.",
    form_password_matches_identifier:
      "Je wachtwoord mag niet gelijk zijn aan je e-mailadres, telefoonnummer of gebruikersnaam. Kies een ander wachtwoord.",
    form_new_password_matches_current:
      "Je nieuwe wachtwoord mag niet hetzelfde zijn als je huidige wachtwoord.",
    form_password_untrusted__sign_in:
      "Je wachtwoord is mogelijk gelekt. Ga verder met een andere aanmeldmethode en stel daarna een nieuw wachtwoord in.",
    external_account_not_found:
      "Account niet gevonden. Registreer je of meld je aan met een ander account.",
    oauth_access_denied: "Je hebt geen toegang tot je account gegeven.",
    action_blocked:
      "Deze actie kon niet worden uitgevoerd. Probeer het later opnieuw of neem contact met ons op.",
    something_went_wrong: "Er ging iets mis. Probeer het opnieuw.",
    too_many_requests: "Te veel pogingen. Wacht even en probeer het opnieuw.",
    signup_rate_limit_exceeded: "Te veel pogingen. Wacht even en probeer het opnieuw.",
    ticket_expired_code: "Deze link is verlopen. Begin opnieuw of vraag een nieuwe link aan.",
    ticket_invalid_code:
      "Deze link is niet meer geldig of werd al gebruikt. Begin opnieuw of vraag een nieuwe link aan.",
    protect_check_execution_failed: "De controle is niet voltooid. Probeer het opnieuw.",
    protect_check_timed_out: "De controle duurde te lang. Probeer het opnieuw.",
    protect_check_required:
      "Deze aanmelding vraagt een extra controle die hier niet getoond kan worden. Probeer het opnieuw.",
    protect_check_script_load_failed:
      "De controle kon niet geladen worden. Controleer je internetverbinding en probeer opnieuw.",
    protect_check_invalid_script:
      "De controle kon niet geladen worden. Neem contact met ons op als dit blijft gebeuren.",
    protect_check_invalid_sdk_url: "De controle kon niet starten. Neem contact met ons op.",
    protect_check_unsupported_environment:
      "De controle werkt niet in deze omgeving. Gebruik een gewone browser.",
  },
};
