/** /api/v1/admin: agenda, blocked periods, opening hours and detailing work hours (F3.2). */
import type { FastifyPluginAsync } from "fastify";
import { parseInput } from "../../http/validation.ts";
import {
  blockedCreate,
  blockedListQuery,
  blockedPatch,
  deleteQuery,
  idParams,
  openingHoursPut,
  scheduleQuery,
  workHoursPut,
} from "../../schemas/admin.ts";
import {
  createBlockedPeriod,
  deleteBlockedPeriod,
  getHours,
  listBlockedPeriods,
  putHours,
  scheduleView,
  updateBlockedPeriod,
} from "../../services/admin-schedule.service.ts";
import { defined } from "./shared.ts";

export const scheduleRoutes: FastifyPluginAsync = async (app) => {
  app.get("/schedule", async (request) => ({
    data: await scheduleView(app.db, request.principal, parseInput(scheduleQuery, request.query)),
  }));

  app.get("/blocked-periods", async (request) =>
    listBlockedPeriods(app.db, request.principal, parseInput(blockedListQuery, request.query)),
  );

  app.post("/blocked-periods", async (request, reply) => {
    const body = parseInput(blockedCreate, request.body);
    const data = await createBlockedPeriod(app.db, request.principal, {
      startsOn: body.startsOn,
      endsOn: body.endsOn,
      startTime: body.startTime ?? null,
      endTime: body.endTime ?? null,
      reason: body.reason,
      requestId: request.id,
    });
    return reply.status(201).send({ data });
  });

  app.patch("/blocked-periods/:id", async (request) => {
    const { id } = parseInput(idParams, request.params);
    const body = parseInput(blockedPatch, request.body);
    return {
      data: await updateBlockedPeriod(app.db, request.principal, {
        id,
        ...defined(body),
        expectedVersion: body.expectedVersion,
        requestId: request.id,
      }),
    };
  });

  app.delete("/blocked-periods/:id", async (request, reply) => {
    const { id } = parseInput(idParams, request.params);
    const { expectedVersion } = parseInput(deleteQuery, request.query);
    await deleteBlockedPeriod(app.db, request.principal, {
      id,
      expectedVersion,
      requestId: request.id,
    });
    return reply.status(204).send();
  });

  for (const [path, kind, schema] of [
    ["/opening-hours", "opening", openingHoursPut],
    ["/detailing-work-hours", "detailing", workHoursPut],
  ] as const) {
    app.get(path, async (request) => ({ data: await getHours(app.db, request.principal, kind) }));
    app.put(path, async (request) => {
      const body = parseInput(schema, request.body);
      return {
        data: await putHours(app.db, request.principal, kind, {
          days: body.days,
          revision: body.revision,
          requestId: request.id,
        }),
      };
    });
  }
};
