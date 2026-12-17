/**
 * /api/v1/admin: service categories, services, vehicle categories, prices, durations and the
 * combination rules (F3.2, owner only through the services).
 */
import type { FastifyPluginAsync } from "fastify";
import { parseInput } from "../../http/validation.ts";
import {
  deleteQuery,
  durationListQuery,
  durationsPut,
  idParams,
  priceListQuery,
  pricePatch,
  pricesPut,
  serviceCategoryCreate,
  serviceCategoryPatch,
  serviceCreate,
  serviceListQuery,
  servicePatch,
  vehicleCreate,
  vehiclePatch,
} from "../../schemas/admin.ts";
import {
  combinationRulesAdmin,
  createService,
  createServiceCategory,
  createVehicleCategory,
  deleteService,
  deleteServiceCategory,
  deleteVehicleCategory,
  durationOverview,
  listPricesAdmin,
  listServiceCategoriesAdmin,
  listServicesAdmin,
  listVehicleCategoriesAdmin,
  patchPrice,
  putDurations,
  putPrices,
  updateService,
  updateServiceCategory,
  updateVehicleCategory,
} from "../../services/admin-catalog.service.ts";
import { defined } from "./shared.ts";

export const catalogRoutes: FastifyPluginAsync = async (app) => {
  // ---- Service categories ----
  app.get("/service-categories", async (request) => ({
    data: await listServiceCategoriesAdmin(app.db, request.principal),
  }));
  app.post("/service-categories", async (request, reply) => {
    const body = parseInput(serviceCategoryCreate, request.body);
    const data = await createServiceCategory(app.db, request.principal, {
      ...body,
      requestId: request.id,
    });
    return reply.status(201).send({ data });
  });
  app.patch("/service-categories/:id", async (request) => {
    const { id } = parseInput(idParams, request.params);
    const { expectedVersion, ...patch } = parseInput(serviceCategoryPatch, request.body);
    return {
      data: await updateServiceCategory(app.db, request.principal, {
        id,
        expectedVersion,
        patch: defined(patch),
        requestId: request.id,
      }),
    };
  });
  app.delete("/service-categories/:id", async (request, reply) => {
    const { id } = parseInput(idParams, request.params);
    const { expectedVersion } = parseInput(deleteQuery, request.query);
    await deleteServiceCategory(app.db, request.principal, {
      id,
      expectedVersion,
      requestId: request.id,
    });
    return reply.status(204).send();
  });

  // ---- Vehicle categories ----
  app.get("/vehicle-categories", async (request) => ({
    data: await listVehicleCategoriesAdmin(app.db, request.principal),
  }));
  app.post("/vehicle-categories", async (request, reply) => {
    const body = parseInput(vehicleCreate, request.body);
    const data = await createVehicleCategory(app.db, request.principal, {
      ...body,
      requestId: request.id,
    });
    return reply.status(201).send({ data });
  });
  app.patch("/vehicle-categories/:id", async (request) => {
    const { id } = parseInput(idParams, request.params);
    const { expectedVersion, ...patch } = parseInput(vehiclePatch, request.body);
    return {
      data: await updateVehicleCategory(app.db, request.principal, {
        id,
        expectedVersion,
        patch: defined(patch),
        requestId: request.id,
      }),
    };
  });
  app.delete("/vehicle-categories/:id", async (request, reply) => {
    const { id } = parseInput(idParams, request.params);
    const { expectedVersion } = parseInput(deleteQuery, request.query);
    await deleteVehicleCategory(app.db, request.principal, {
      id,
      expectedVersion,
      requestId: request.id,
    });
    return reply.status(204).send();
  });

  // ---- Services ----
  app.get("/services", async (request) => {
    const query = parseInput(serviceListQuery, request.query);
    return {
      data: await listServicesAdmin(app.db, request.principal, {
        category: query.category,
        active: query.active === undefined ? undefined : query.active === "true",
      }),
    };
  });
  app.post("/services", async (request, reply) => {
    const body = parseInput(serviceCreate, request.body);
    const data = await createService(app.db, request.principal, { ...body, requestId: request.id });
    return reply.status(201).send({ data });
  });
  app.patch("/services/:id", async (request) => {
    const { id } = parseInput(idParams, request.params);
    const { expectedVersion, ...patch } = parseInput(servicePatch, request.body);
    return {
      data: await updateService(app.db, request.principal, {
        id,
        expectedVersion,
        patch: defined(patch),
        requestId: request.id,
      }),
    };
  });
  app.delete("/services/:id", async (request, reply) => {
    const { id } = parseInput(idParams, request.params);
    const { expectedVersion } = parseInput(deleteQuery, request.query);
    await deleteService(app.db, request.principal, { id, expectedVersion, requestId: request.id });
    return reply.status(204).send();
  });

  app.get("/combination-rules", async (request) => ({
    data: await combinationRulesAdmin(app.db, request.principal),
  }));

  // ---- Prices ----
  app.get("/prices", async (request) => ({
    data: await listPricesAdmin(
      app.db,
      request.principal,
      parseInput(priceListQuery, request.query),
    ),
  }));
  app.put("/prices", async (request) => {
    const body = parseInput(pricesPut, request.body);
    return { data: await putPrices(app.db, request.principal, { ...body, requestId: request.id }) };
  });
  app.patch("/prices/:id", async (request) => {
    const { id } = parseInput(idParams, request.params);
    const body = parseInput(pricePatch, request.body);
    return {
      data: await patchPrice(app.db, request.principal, {
        id,
        ...defined(body),
        expectedVersion: body.expectedVersion,
        requestId: request.id,
      }),
    };
  });

  // ---- Durations ----
  app.get("/service-durations", async (request) => ({
    data: await durationOverview(
      app.db,
      request.principal,
      parseInput(durationListQuery, request.query),
    ),
  }));
  app.put("/service-durations", async (request) => {
    const body = parseInput(durationsPut, request.body);
    return {
      data: await putDurations(app.db, request.principal, { ...body, requestId: request.id }),
    };
  });
};
