/**
 * /api/v1/admin: travel zones, postcode rules, business settings, customers, enquiries, staff,
 * audit log, promotions and gallery (F3.2). Rights are checked in the services.
 */
import type { FastifyPluginAsync } from "fastify";
import type { IdentityProvider } from "../../auth/identity.ts";
import { parseInput } from "../../http/validation.ts";
import {
  auditListQuery,
  customerListQuery,
  deleteQuery,
  enquiryListQuery,
  enquiryPatch,
  galleryCreate,
  galleryOrder,
  galleryPatch,
  idParams,
  lookupQuery,
  promotionCreate,
  promotionPatch,
  ruleCreate,
  ruleListQuery,
  rulePatch,
  settingsPatch,
  staffCreate,
  staffPatch,
  zoneCreate,
  zonePatch,
} from "../../schemas/admin.ts";
import {
  createRule,
  createZone,
  deleteRule,
  getSettingsAdmin,
  listRulesAdmin,
  listZonesAdmin,
  lookupZone,
  updateRule,
  updateSettings,
  updateZone,
} from "../../services/admin-zones.service.ts";
import {
  getCustomer,
  getEnquiry,
  listAudit,
  listCustomers,
  listEnquiries,
  listStaff,
  updateEnquiry,
} from "../../services/admin-people.service.ts";
import {
  createGalleryItem,
  createPromotion,
  deleteGalleryItem,
  deletePromotion,
  listGallery,
  reorderGallery,
  listPromotions,
  updateGalleryItem,
  updatePromotion,
} from "../../services/admin-content.service.ts";
import {
  addStaffMember,
  updateStaffMember,
  type StaffMember,
} from "../../services/staff.service.ts";
import { defined } from "./shared.ts";

const presentStaff = (row: StaffMember) => ({
  id: row.id,
  clerkUserId: row.clerkUserId,
  displayName: row.displayName,
  role: row.role,
  active: row.active,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
  version: row.version,
});

export function businessRoutes(identity: IdentityProvider | null): FastifyPluginAsync {
  return async (app) => {
    // ---- Travel zones and postcode rules ----
    app.get("/travel-zones", async (request) => ({
      data: await listZonesAdmin(app.db, request.principal),
    }));
    app.get("/travel-zones/lookup", async (request) => {
      const { postcode } = parseInput(lookupQuery, request.query);
      return { data: await lookupZone(app.db, request.principal, postcode) };
    });
    app.post("/travel-zones", async (request, reply) => {
      const body = parseInput(zoneCreate, request.body);
      const data = await createZone(app.db, request.principal, { ...body, requestId: request.id });
      return reply.status(201).send({ data });
    });
    app.patch("/travel-zones/:id", async (request) => {
      const { id } = parseInput(idParams, request.params);
      const { expectedVersion, ...patch } = parseInput(zonePatch, request.body);
      return {
        data: await updateZone(app.db, request.principal, {
          id,
          expectedVersion,
          patch: defined(patch),
          requestId: request.id,
        }),
      };
    });
    app.get("/postcode-rules", async (request) => ({
      data: await listRulesAdmin(
        app.db,
        request.principal,
        parseInput(ruleListQuery, request.query),
      ),
    }));
    app.post("/postcode-rules", async (request, reply) => {
      const body = parseInput(ruleCreate, request.body);
      const data = await createRule(app.db, request.principal, { ...body, requestId: request.id });
      return reply.status(201).send({ data });
    });
    app.patch("/postcode-rules/:id", async (request) => {
      const { id } = parseInput(idParams, request.params);
      const { expectedVersion, ...patch } = parseInput(rulePatch, request.body);
      return {
        data: await updateRule(app.db, request.principal, {
          id,
          expectedVersion,
          patch: defined(patch),
          requestId: request.id,
        }),
      };
    });
    app.delete("/postcode-rules/:id", async (request, reply) => {
      const { id } = parseInput(idParams, request.params);
      const { expectedVersion } = parseInput(deleteQuery, request.query);
      await deleteRule(app.db, request.principal, { id, expectedVersion, requestId: request.id });
      return reply.status(204).send();
    });

    // ---- Business settings ----
    app.get("/settings", async (request) => ({
      data: await getSettingsAdmin(app.db, request.principal),
    }));
    app.patch("/settings", async (request) => {
      const { expectedVersion, ...patch } = parseInput(settingsPatch, request.body);
      return {
        data: await updateSettings(app.db, request.principal, {
          expectedVersion,
          patch: defined(patch),
          requestId: request.id,
        }),
      };
    });

    // ---- Customers (read only) ----
    app.get("/customers", async (request) =>
      listCustomers(app.db, request.principal, parseInput(customerListQuery, request.query)),
    );
    app.get("/customers/:id", async (request) => {
      const { id } = parseInput(idParams, request.params);
      return { data: await getCustomer(app.db, request.principal, id) };
    });

    // ---- Enquiries ----
    app.get("/enquiries", async (request) =>
      listEnquiries(app.db, request.principal, parseInput(enquiryListQuery, request.query)),
    );
    app.get("/enquiries/:id", async (request) => {
      const { id } = parseInput(idParams, request.params);
      return { data: await getEnquiry(app.db, request.principal, id) };
    });
    app.patch("/enquiries/:id", async (request) => {
      const { id } = parseInput(idParams, request.params);
      const body = parseInput(enquiryPatch, request.body);
      return {
        data: await updateEnquiry(app.db, request.principal, {
          id,
          ...defined(body),
          expectedVersion: body.expectedVersion,
          requestId: request.id,
        }),
      };
    });

    // ---- Staff (owner) ----
    app.get("/staff", async (request) => ({ data: await listStaff(app.db, request.principal) }));
    app.post("/staff", async (request, reply) => {
      const body = parseInput(staffCreate, request.body);
      const created = await addStaffMember(app.db, identity, request.principal, {
        ...body,
        requestId: request.id,
      });
      return reply.status(201).send({ data: presentStaff(created) });
    });
    app.patch("/staff/:id", async (request) => {
      const { id } = parseInput(idParams, request.params);
      const body = parseInput(staffPatch, request.body);
      const updated = await updateStaffMember(app.db, request.principal, {
        staffMemberId: id,
        ...defined(body),
        expectedVersion: body.expectedVersion,
        requestId: request.id,
      });
      return { data: presentStaff(updated) };
    });

    // ---- Audit log (owner, read only) ----
    app.get("/audit-log", async (request) =>
      listAudit(app.db, request.principal, parseInput(auditListQuery, request.query)),
    );

    // ---- Promotions ----
    app.get("/promotions", async (request) => ({
      data: await listPromotions(app.db, request.principal),
    }));
    app.post("/promotions", async (request, reply) => {
      const body = parseInput(promotionCreate, request.body);
      const data = await createPromotion(app.db, request.principal, {
        ...body,
        requestId: request.id,
      });
      return reply.status(201).send({ data });
    });
    app.patch("/promotions/:id", async (request) => {
      const { id } = parseInput(idParams, request.params);
      const body = parseInput(promotionPatch, request.body);
      return {
        data: await updatePromotion(app.db, request.principal, {
          id,
          ...defined(body),
          expectedVersion: body.expectedVersion,
          requestId: request.id,
        }),
      };
    });
    app.delete("/promotions/:id", async (request, reply) => {
      const { id } = parseInput(idParams, request.params);
      const { expectedVersion } = parseInput(deleteQuery, request.query);
      await deletePromotion(app.db, request.principal, {
        id,
        expectedVersion,
        requestId: request.id,
      });
      return reply.status(204).send();
    });

    // ---- Gallery (F3.2 metadata; F4.11 uploaded photos via /media) ----
    app.get("/gallery", async (request) => ({
      data: await listGallery(app.db, request.principal),
    }));
    app.post("/gallery", async (request, reply) => {
      const body = parseInput(galleryCreate, request.body);
      const data = await createGalleryItem(app.db, request.principal, {
        ...body,
        requestId: request.id,
      });
      return reply.status(201).send({ data });
    });
    // F4.11: the whole order at once, in one transaction.
    app.put("/gallery/order", async (request) => {
      const body = parseInput(galleryOrder, request.body);
      return {
        data: await reorderGallery(app.db, request.principal, { ...body, requestId: request.id }),
      };
    });
    app.patch("/gallery/:id", async (request) => {
      const { id } = parseInput(idParams, request.params);
      const { expectedVersion, ...patch } = parseInput(galleryPatch, request.body);
      return {
        data: await updateGalleryItem(app.db, request.principal, {
          id,
          expectedVersion,
          patch: defined(patch),
          requestId: request.id,
        }),
      };
    });
    app.delete("/gallery/:id", async (request, reply) => {
      const { id } = parseInput(idParams, request.params);
      const { expectedVersion } = parseInput(deleteQuery, request.query);
      await deleteGalleryItem(app.db, request.principal, {
        id,
        expectedVersion,
        requestId: request.id,
      });
      return reply.status(204).send();
    });
  };
}
