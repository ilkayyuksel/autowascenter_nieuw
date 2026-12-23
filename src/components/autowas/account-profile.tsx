import { useEffect, useState, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { Building2, CheckCircle2, UserRound } from "lucide-react";

import {
  accountTypeLabel,
  formatAddress,
  formatVat,
  missingLabel,
  type AccountType,
  type OwnAddress,
  type OwnProfile,
} from "@/lib/account-api";
import { addressCountries, onboardingSchema, profileUpdateSchema } from "@/lib/demo-validation";
import { useAccountAction, useAccountClient } from "./account-data";
import { ActionDialog, Field, FlashMessage } from "./admin/ui";

/**
 * F4.10: onboarding after Clerk sign-up and the customer/business profile of "Mijn account".
 * The rules are the API's own (src/lib/demo-validation.ts); the server checks everything again and
 * decides. A change is shown as saved only after the API confirmed it; input stays on any error.
 * The e-mail address is read-only here: it comes from Clerk, verified.
 */

type AddressForm = {
  street: string;
  houseNumber: string;
  box: string;
  postcode: string;
  city: string;
  country: string;
};
type CompanyForm = {
  companyName: string;
  vatNumber: string;
  enterpriseNumber: string;
  billingEmail: string;
};
type Errors = Record<string, string>;

const emptyAddress: AddressForm = {
  street: "",
  houseNumber: "",
  box: "",
  postcode: "",
  city: "",
  country: "BE",
};
const addressForm = (a: OwnAddress | null): AddressForm =>
  a ? { ...a, box: a.box ?? "" } : { ...emptyAddress };
const addressBody = (f: AddressForm) => ({
  street: f.street,
  houseNumber: f.houseNumber,
  box: f.box.trim() === "" ? null : f.box,
  postcode: f.postcode,
  city: f.city,
  country: f.country,
});
const companyForm = (p: OwnProfile): CompanyForm => ({
  companyName: p.company?.companyName ?? "",
  vatNumber: formatVat(p.company?.vatNumber ?? null) ?? "",
  enterpriseNumber: p.company?.enterpriseNumber ?? "",
  billingEmail: p.company?.billingEmail ?? "",
});
const companyBody = (c: CompanyForm) => ({
  companyName: c.companyName,
  vatNumber: c.vatNumber.trim() === "" ? null : c.vatNumber,
  enterpriseNumber: c.enterpriseNumber.trim() === "" ? null : c.enterpriseNumber,
  billingEmail: c.billingEmail.trim() === "" ? null : c.billingEmail,
});

/** Zod issues → "company.companyName": message (the API uses the same dotted keys). */
function issueErrors(issues: readonly { path: readonly PropertyKey[]; message: string }[]): Errors {
  const errors: Errors = {};
  for (const issue of issues) {
    const key = issue.path.map(String).join(".") || "body";
    errors[key] ??= issue.message;
  }
  return errors;
}

/** One form state for onboarding and profile: person, type, company, two optional addresses. */
function useProfileState(profile: OwnProfile) {
  const initial = () => ({
    firstName: profile.firstName ?? "",
    lastName: profile.lastName ?? "",
    phone: profile.phone ?? "",
    accountType: profile.accountType,
    company: companyForm(profile),
    billingOn: profile.billingAddress !== null,
    billing: addressForm(profile.billingAddress),
    serviceOn: profile.serviceAddress !== null,
    service: addressForm(profile.serviceAddress),
  });
  const [form, setForm] = useState(initial);
  const reset = () => setForm(initial());
  return { form, setForm, reset };
}
type ProfileForm = ReturnType<typeof useProfileState>["form"];

function body(form: ProfileForm, mode: "onboarding" | "update") {
  const business = form.accountType === "business";
  return {
    firstName: form.firstName,
    lastName: form.lastName,
    phone: form.phone,
    ...(form.accountType ? { accountType: form.accountType } : {}),
    ...(business ? { company: companyBody(form.company) } : {}),
    // Onboarding leaves an unused address out; an update removes it (null).
    ...(form.billingOn
      ? { billingAddress: addressBody(form.billing) }
      : mode === "update"
        ? { billingAddress: null }
        : {}),
    ...(form.serviceOn
      ? { serviceAddress: addressBody(form.service) }
      : mode === "update"
        ? { serviceAddress: null }
        : {}),
  };
}

// ---- Form parts ---------------------------------------------------------------------------------

function AddressFields({
  name,
  value,
  onChange,
  errors,
}: {
  name: "billingAddress" | "serviceAddress";
  value: AddressForm;
  onChange: (value: AddressForm) => void;
  errors: Errors;
}) {
  const set = (key: keyof AddressForm) => (e: { target: { value: string } }) =>
    onChange({ ...value, [key]: e.target.value });
  const err = (key: string) => errors[`${name}.${key}`];
  return (
    <div className="account-address" data-testid={`address-${name}`}>
      <div className="account-address__row account-address__row--street">
        <Field label="Straat" error={err("street")}>
          <input
            autoComplete="address-line1"
            maxLength={120}
            value={value.street}
            onChange={set("street")}
          />
        </Field>
        <Field label="Huisnummer" error={err("houseNumber")}>
          <input maxLength={10} value={value.houseNumber} onChange={set("houseNumber")} />
        </Field>
        <Field label="Bus (optioneel)" error={err("box")}>
          <input maxLength={10} value={value.box} onChange={set("box")} />
        </Field>
      </div>
      <div className="account-address__row">
        <Field label="Postcode" error={err("postcode")}>
          <input
            autoComplete="postal-code"
            maxLength={10}
            value={value.postcode}
            onChange={set("postcode")}
          />
        </Field>
        <Field label="Gemeente" error={err("city")}>
          <input
            autoComplete="address-level2"
            maxLength={80}
            value={value.city}
            onChange={set("city")}
          />
        </Field>
        <Field label="Land" error={err("country")}>
          <select value={value.country} onChange={set("country")}>
            {Object.entries(addressCountries).map(([code, label]) => (
              <option key={code} value={code}>
                {label}
              </option>
            ))}
          </select>
        </Field>
      </div>
    </div>
  );
}

function OptionalAddress({
  title,
  hint,
  enabled,
  onToggle,
  children,
}: {
  title: string;
  hint: string;
  enabled: boolean;
  onToggle: (value: boolean) => void;
  children: ReactNode;
}) {
  return (
    <fieldset className="account-fieldset">
      <legend>{title}</legend>
      <label className="booking-checkbox">
        <input type="checkbox" checked={enabled} onChange={(e) => onToggle(e.target.checked)} />
        {hint}
      </label>
      {enabled && children}
    </fieldset>
  );
}

function AccountTypeChoice({
  value,
  onChange,
  error,
}: {
  value: AccountType | null;
  onChange: (value: AccountType) => void;
  error?: string | undefined;
}) {
  return (
    <fieldset className="account-fieldset">
      <legend>Ik maak een account aan als</legend>
      <div className="account-type" role="radiogroup" aria-label="Accounttype">
        {(["individual", "business"] as const).map((type) => (
          <label key={type} className={`account-type__option${value === type ? " active" : ""}`}>
            <input
              type="radio"
              name="accountType"
              value={type}
              checked={value === type}
              onChange={() => onChange(type)}
            />
            {type === "individual" ? (
              <UserRound size={20} aria-hidden="true" />
            ) : (
              <Building2 size={20} aria-hidden="true" />
            )}
            <span>
              <strong>{accountTypeLabel[type]}</strong>
              <small>
                {type === "individual"
                  ? "Voor jezelf, zonder bedrijfsgegevens."
                  : "Voor een bedrijf, met bedrijfsnaam en btw-nummer."}
              </small>
            </span>
          </label>
        ))}
      </div>
      {error && <small className="adm-field__error">{error}</small>}
    </fieldset>
  );
}

function CompanyFields({
  value,
  onChange,
  errors,
}: {
  value: CompanyForm;
  onChange: (value: CompanyForm) => void;
  errors: Errors;
}) {
  const set = (key: keyof CompanyForm) => (e: { target: { value: string } }) =>
    onChange({ ...value, [key]: e.target.value });
  return (
    <fieldset className="account-fieldset" data-testid="company-fields">
      <legend>Bedrijfsgegevens</legend>
      <div className="form-row">
        <Field label="Bedrijfsnaam" error={errors["company.companyName"]}>
          <input
            autoComplete="organization"
            maxLength={120}
            value={value.companyName}
            onChange={set("companyName")}
          />
        </Field>
        <Field
          label="Btw-nummer (optioneel)"
          hint="Bv. BE 0123.456.749. We controleren alleen de schrijfwijze."
          error={errors["company.vatNumber"]}
        >
          <input maxLength={30} value={value.vatNumber} onChange={set("vatNumber")} />
        </Field>
      </div>
      <div className="form-row">
        <Field
          label="Ondernemingsnummer (optioneel)"
          hint="Alleen als het afwijkt van je btw-nummer."
          error={errors["company.enterpriseNumber"]}
        >
          <input maxLength={20} value={value.enterpriseNumber} onChange={set("enterpriseNumber")} />
        </Field>
        <Field
          label="Facturatie-e-mailadres (optioneel)"
          hint="Alleen als facturen naar een ander adres moeten."
          error={errors["company.billingEmail"]}
        >
          <input
            type="email"
            maxLength={254}
            value={value.billingEmail}
            onChange={set("billingEmail")}
          />
        </Field>
      </div>
    </fieldset>
  );
}

function PersonFields({
  form,
  setForm,
  errors,
  profile,
  business,
}: {
  form: ProfileForm;
  setForm: (f: ProfileForm) => void;
  errors: Errors;
  profile: OwnProfile;
  business: boolean;
}) {
  return (
    <fieldset className="account-fieldset">
      <legend>{business ? "Contactpersoon" : "Jouw gegevens"}</legend>
      <div className="form-row">
        <Field label="Voornaam" error={errors["firstName"]}>
          <input
            autoComplete="given-name"
            maxLength={60}
            value={form.firstName}
            onChange={(e) => setForm({ ...form, firstName: e.target.value })}
          />
        </Field>
        <Field label="Familienaam" error={errors["lastName"]}>
          <input
            autoComplete="family-name"
            maxLength={80}
            value={form.lastName}
            onChange={(e) => setForm({ ...form, lastName: e.target.value })}
          />
        </Field>
      </div>
      <div className="form-row">
        <Field
          label="E-mailadres"
          hint={
            profile.emailVerified
              ? "Bevestigd. Je e-mailadres wijzig je via je aanmeldaccount."
              : "Nog niet bevestigd. Je e-mailadres wijzig je via je aanmeldaccount."
          }
        >
          <input type="email" value={profile.email} readOnly aria-readonly="true" />
        </Field>
        <Field label="Gsm-nummer" error={errors["phone"]}>
          <input
            type="tel"
            autoComplete="tel"
            maxLength={30}
            value={form.phone}
            onChange={(e) => setForm({ ...form, phone: e.target.value })}
          />
        </Field>
      </div>
    </fieldset>
  );
}

// ---- Onboarding ---------------------------------------------------------------------------------

/**
 * The registration step after Clerk verified the e-mail address. Until it is completed, the
 * account is not a finished registration and the portal shows only this form.
 */
export function OnboardingForm({
  profile,
  onCompleted,
}: {
  profile: OwnProfile;
  /** F4.12: after a confirmed registration, e.g. back to the booking wizard. */
  onCompleted?: () => void;
}) {
  const api = useAccountClient();
  const action = useAccountAction();
  const { form, setForm } = useProfileState(profile);
  const [errors, setErrors] = useState<Errors>({});
  const business = form.accountType === "business";

  return (
    <form
      className="portal-panel account-profile account-onboarding"
      noValidate
      data-testid="account-onboarding"
      onSubmit={async (event) => {
        event.preventDefault();
        const payload = body(form, "onboarding");
        const checked = onboardingSchema.safeParse(payload);
        if (!checked.success) {
          setErrors(issueErrors(checked.error.issues));
          action.setFlash({ kind: "error", text: "Controleer de gemarkeerde velden." });
          return;
        }
        setErrors({});
        const result = await action.run(
          () => api.post<OwnProfile>("/onboarding", payload),
          "Je registratie is voltooid.",
        );
        if (!result.ok) setErrors(result.error.fields);
        else onCompleted?.();
      }}
    >
      <CheckCircle2 size={28} aria-hidden="true" />
      <h2>Vervolledig je registratie</h2>
      <p>
        Je e-mailadres is bevestigd. Vul nog je gegevens in, dan is je account klaar. Adressen zijn
        optioneel en kan je later aanvullen.
      </p>
      <FlashMessage flash={action.flash} />
      <PersonFields
        form={form}
        setForm={setForm}
        errors={errors}
        profile={profile}
        business={business}
      />
      <AccountTypeChoice
        value={form.accountType}
        onChange={(accountType) => setForm({ ...form, accountType })}
        error={errors["accountType"]}
      />
      {business && (
        <CompanyFields
          value={form.company}
          onChange={(company) => setForm({ ...form, company })}
          errors={errors}
        />
      )}
      {form.accountType && (
        <>
          <OptionalAddress
            title="Facturatieadres"
            hint="Facturatieadres nu toevoegen"
            enabled={form.billingOn}
            onToggle={(billingOn) => setForm({ ...form, billingOn })}
          >
            <AddressFields
              name="billingAddress"
              value={form.billing}
              onChange={(billing) => setForm({ ...form, billing })}
              errors={errors}
            />
          </OptionalAddress>
          <OptionalAddress
            title="Standaard serviceadres"
            hint="Adres waar we meestal langskomen voor detailing op locatie"
            enabled={form.serviceOn}
            onToggle={(serviceOn) => setForm({ ...form, serviceOn })}
          >
            <AddressFields
              name="serviceAddress"
              value={form.service}
              onChange={(service) => setForm({ ...form, service })}
              errors={errors}
            />
          </OptionalAddress>
        </>
      )}
      <button className="button" disabled={action.pending} aria-busy={action.pending}>
        {action.pending ? "Bezig met opslaan…" : "Registratie voltooien"}
      </button>
    </form>
  );
}

// ---- Profile ------------------------------------------------------------------------------------

export function ProfileEditor({ profile }: { profile: OwnProfile }) {
  const api = useAccountClient();
  const action = useAccountAction();
  const { form, setForm, reset } = useProfileState(profile);
  const [errors, setErrors] = useState<Errors>({});
  const [confirmIndividual, setConfirmIndividual] = useState(false);
  const business = form.accountType === "business";
  // Take over the server's values after a refetch (after saving or a version conflict).
  useEffect(() => {
    reset();
    setErrors({});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profile.version]);

  return (
    <form
      className="portal-panel account-profile"
      noValidate
      data-testid="account-profile"
      onSubmit={async (event) => {
        event.preventDefault();
        const payload = body(form, "update");
        const checked = profileUpdateSchema.safeParse(payload);
        if (!checked.success) {
          setErrors(issueErrors(checked.error.issues));
          action.setFlash({ kind: "error", text: "Controleer de gemarkeerde velden." });
          return;
        }
        setErrors({});
        const result = await action.run(
          () => api.patch<OwnProfile>("", { ...payload, expectedVersion: profile.version }),
          "Je gegevens zijn opgeslagen.",
        );
        if (!result.ok) setErrors(result.error.fields);
      }}
    >
      {business ? (
        <Building2 size={28} aria-hidden="true" />
      ) : (
        <UserRound size={28} aria-hidden="true" />
      )}
      <h2>{business ? "Bedrijfsgegevens" : "Jouw gegevens"}</h2>
      <p>
        Wijzigingen gelden voor nieuwe aanvragen. Aanvragen die je al deed, behouden de gegevens
        waarmee je ze indiende.
      </p>
      <FlashMessage flash={action.flash} />
      <AccountTypeChoice
        value={form.accountType}
        onChange={(accountType) => {
          if (accountType === "individual" && form.accountType === "business")
            setConfirmIndividual(true);
          else setForm({ ...form, accountType });
        }}
        error={errors["accountType"]}
      />
      <PersonFields
        form={form}
        setForm={setForm}
        errors={errors}
        profile={profile}
        business={business}
      />
      {business && (
        <CompanyFields
          value={form.company}
          onChange={(company) => setForm({ ...form, company })}
          errors={errors}
        />
      )}
      {!business && profile.company && (
        <p className="account-note" data-testid="inactive-company">
          Je bewaarde bedrijfsgegevens ({profile.company.companyName}) zijn niet actief zolang je
          account particulier is. Ze blijven bewaard en worden weer gebruikt als je terug naar
          Bedrijf wisselt.
        </p>
      )}
      <OptionalAddress
        title="Facturatieadres"
        hint="Een facturatieadres gebruiken"
        enabled={form.billingOn}
        onToggle={(billingOn) => setForm({ ...form, billingOn })}
      >
        <AddressFields
          name="billingAddress"
          value={form.billing}
          onChange={(billing) => setForm({ ...form, billing })}
          errors={errors}
        />
      </OptionalAddress>
      <OptionalAddress
        title="Standaard serviceadres"
        hint="Een standaard serviceadres gebruiken"
        enabled={form.serviceOn}
        onToggle={(serviceOn) => setForm({ ...form, serviceOn })}
      >
        <AddressFields
          name="serviceAddress"
          value={form.service}
          onChange={(service) => setForm({ ...form, service })}
          errors={errors}
        />
      </OptionalAddress>
      <div className="account-profile__actions">
        <button className="button" disabled={action.pending} aria-busy={action.pending}>
          {action.pending ? "Bezig met opslaan…" : "Gegevens opslaan"}
        </button>
        <button
          type="button"
          className="button light"
          disabled={action.pending}
          onClick={() => {
            reset();
            setErrors({});
            action.setFlash(null);
          }}
        >
          Annuleren
        </button>
      </div>
      {confirmIndividual && (
        <ActionDialog
          title="Overschakelen naar particulier?"
          description="Je bedrijfsgegevens worden niet verwijderd, maar zijn niet meer actief voor nieuwe aanvragen. Aanvragen die je als bedrijf deed, behouden hun bedrijfsgegevens. De wissel gebeurt pas als je je gegevens opslaat."
          confirmLabel="Ja, particulier"
          pending={false}
          onClose={() => setConfirmIndividual(false)}
          onSubmit={() => {
            setForm({ ...form, accountType: "individual" });
            return true;
          }}
        />
      )}
    </form>
  );
}

// ---- Overview -----------------------------------------------------------------------------------

export function ProfileSummary({ profile }: { profile: OwnProfile }) {
  const business = profile.accountType === "business";
  const name = [profile.firstName, profile.lastName].filter(Boolean).join(" ");
  return (
    <section className="portal-panel account-summary" data-testid="account-summary">
      <header>
        <span className="eyebrow">MIJN GEGEVENS</span>
        {profile.accountType && (
          <span className="status-badge" data-testid="account-type">
            {accountTypeLabel[profile.accountType]}
          </span>
        )}
      </header>
      <dl>
        {business && profile.company && (
          <div className="account-row">
            <dt>Bedrijf</dt>
            <dd>
              {profile.company.companyName}
              {profile.company.vatNumber ? ` · ${formatVat(profile.company.vatNumber)}` : ""}
            </dd>
          </div>
        )}
        <div className="account-row">
          <dt>{business ? "Contactpersoon" : "Naam"}</dt>
          <dd>{name || "—"}</dd>
        </div>
        <div className="account-row">
          <dt>Contact</dt>
          <dd>
            {profile.email}
            {profile.phone ? ` · ${profile.phone}` : ""}
          </dd>
        </div>
        {profile.billingAddress && (
          <div className="account-row">
            <dt>Facturatieadres</dt>
            <dd>{formatAddress(profile.billingAddress, addressCountries)}</dd>
          </div>
        )}
      </dl>
      {profile.missing.length > 0 && (
        <p className="adm-warning" role="note" data-testid="account-missing">
          Nog aan te vullen: {profile.missing.map((m) => missingLabel[m] ?? m).join(", ")}.{" "}
          <Link to="/account" search={{ tab: "profiel" }} className="text-link">
            Gegevens aanvullen
          </Link>
        </p>
      )}
    </section>
  );
}
