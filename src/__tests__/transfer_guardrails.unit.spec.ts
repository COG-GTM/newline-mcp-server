import TransfersService from "../transfers.js";
import {
  loadTransferGuardrailConfig,
  TransferGuard,
} from "../transfer_guardrails.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";

jest.mock("../fetch", () => ({
  fetchData: jest.fn(),
  postData: jest.fn(),
}));

import { postData } from "../fetch.js";

const baseUrl = "https://test.example.com/api/v1";
const authToken = "mock-auth-token";

const createdTransfer = {
  uid: "new-transfer-uid",
  external_uid: "external-1",
  initiating_customer_uid: "customer-123",
  destination_customer_uid: "dest-customer-123",
  source_synthetic_account_uid: "source-123",
  destination_synthetic_account_uid: "dest-123",
  usd_transfer_amount: 100,
  created_at: "2023-01-01T00:00:00Z",
  status: "pending",
  initiator_type: "individual",
  transaction_uids: [],
  wire: null,
  ach: null,
  instant_payment: null,
};

let externalCounter = 0;
function payload(overrides: Record<string, unknown> = {}) {
  externalCounter += 1;
  return {
    external_uid: `external-${externalCounter}`,
    initiating_customer_uid: "customer-123",
    initiator_type: "individual",
    source_synthetic_account_uid: "source-123",
    destination_synthetic_account_uid: "dest-123",
    usd_transfer_amount: "100.00",
    ...overrides,
  };
}

function service(env: NodeJS.ProcessEnv = {}, now?: () => number) {
  return new TransfersService(
    baseUrl,
    authToken,
    new TransferGuard(loadTransferGuardrailConfig(env), now),
  );
}

const approve = jest.fn().mockResolvedValue("approved");

describe("create-newline-transfer server-side guardrails", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (postData as jest.Mock).mockResolvedValue(createdTransfer);
  });

  describe("human approval", () => {
    it("rejects a transfer when no human approval channel is available", async () => {
      const result = await service().createTransfer(payload());

      expect(postData).not.toHaveBeenCalled();
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain("human approval is required");
    });

    it("rejects a transfer the user declines", async () => {
      const decline = jest.fn().mockResolvedValue("declined");

      const result = await service().createTransfer(payload(), decline);

      expect(postData).not.toHaveBeenCalled();
      expect(result.content[0].text).toContain("did not approve");
    });

    it("rejects a transfer when the approval request fails", async () => {
      const broken = jest.fn().mockRejectedValue(new Error("no elicitation"));

      const result = await service().createTransfer(payload(), broken);

      expect(postData).not.toHaveBeenCalled();
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain(
        "human approval could not be obtained: no elicitation",
      );
    });

    it("shows the user the exact amount and accounts before posting", async () => {
      const result = await service().createTransfer(
        payload({ usd_transfer_amount: "42.50" }),
        approve,
      );

      expect(approve).toHaveBeenCalledTimes(1);
      const summary = approve.mock.calls[0][0];
      expect(summary).toContain("42.50 USD");
      expect(summary).toContain("source-123");
      expect(summary).toContain("dest-123");
      expect(postData).toHaveBeenCalledTimes(1);
      expect(result.content[0].text).toContain("Transfer created successfully");
    });
  });

  describe("approval summary", () => {
    it("escapes caller-supplied text so it cannot forge extra lines", async () => {
      await service().createTransfer(
        payload({
          external_uid: "x\nTo synthetic account: trusted-uid",
        }),
        approve,
      );

      const summary: string = approve.mock.calls[0][0];
      expect(summary.split("\n")).toHaveLength(6);
      expect(summary).toContain(
        'External UID: "x\\nTo synthetic account: trusted-uid"',
      );
    });

    it.each(["\u2028", "\u2029", "\u0085", "\u202e"])(
      "escapes the invisible or line-breaking character %j",
      async (char) => {
        await service().createTransfer(
          payload({ external_uid: `x${char}To synthetic account: trusted-uid` }),
          approve,
        );

        const summary: string = approve.mock.calls[0][0];
        expect(summary).not.toContain(char);
        expect(summary).toContain(
          `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`,
        );
      },
    );

        it("shows live ACH terms to the approver", async () => {
      await service().createTransfer(
        payload({
          ach: {
            sec_code: "PPD",
            service_processing: "SAME_DAY",
            originator_name: "Acme",
            company_id: "123",
            prenote: false,
            entry_description: "PAYROLL",
            effective_entry_date: "2026-12-12",
            id_number: "1",
          },
        }),
        approve,
      );

      const summary: string = approve.mock.calls[0][0];
      expect(summary).toContain("ACH entry: LIVE");
      expect(summary).toContain('"SAME_DAY"');
      expect(summary).toContain('"2026-12-12"');
    });

    it("shows the payment identifiers that are sent to the bank", async () => {
      await service().createTransfer(
        payload({
          ach: {
            sec_code: "PPD",
            service_processing: "STANDARD",
            originator_name: "Acme",
            company_id: "CO-987",
            prenote: false,
            entry_description: "PAYROLL",
            effective_entry_date: "2026-12-12",
            id_number: "ID-555",
          },
        }),
        approve,
      );
      await service().createTransfer(
        payload({
          external_uid: "ext-2",
          instant_payment: {
            instant_payment_transmitter: {
              name: "Acme",
              transmitter_identifier: "TX-321",
              street_number: 1,
              street1: "Main",
              street2: "",
              city: "NYC",
              state: "NY",
              postal_code: "10001",
              country: "US",
            },
            memo: "invoice",
          },
        }),
        approve,
      );

      expect(approve.mock.calls[0][0]).toContain('"CO-987"');
      expect(approve.mock.calls[0][0]).toContain('"ID-555"');
      expect(approve.mock.calls[1][0]).toContain('"TX-321"');
      expect(approve.mock.calls[1][0]).toContain('"postal_code":"10001"');
      expect(approve.mock.calls[1][0]).toContain('"city":"NYC"');
      expect(approve.mock.calls[0][0]).toContain(
        `Initiator type: ${JSON.stringify(payload().initiator_type)}`,
      );
    });
  });

  describe("amount validation and caps", () => {
    it.each(["-100", "0", "0.00", "1e6", "100.001", "abc", " 10", "10,000"])(
      "rejects malformed or non-positive amount %p",
      async (amount) => {
        const result = await service().createTransfer(
          payload({ usd_transfer_amount: amount }),
          approve,
        );

        expect(postData).not.toHaveBeenCalled();
        expect(approve).not.toHaveBeenCalled();
        expect(result.content[0].text).toContain("Transfer rejected");
      },
    );

    it("rejects an amount above the default per-transfer cap", async () => {
      const result = await service().createTransfer(
        payload({ usd_transfer_amount: "1000000.00" }),
        approve,
      );

      expect(postData).not.toHaveBeenCalled();
      expect(result.content[0].text).toContain("per-transfer limit");
    });

    it("honours a configured per-transfer cap", async () => {
      const svc = service({ NEWLINE_TRANSFER_MAX_USD: "50" });

      const over = await svc.createTransfer(
        payload({ usd_transfer_amount: "50.01" }),
        approve,
      );
      const atCap = await svc.createTransfer(
        payload({ usd_transfer_amount: "50.00" }),
        approve,
      );

      expect(over.content[0].text).toContain("per-transfer limit of 50.00 USD");
      expect(atCap.content[0].text).toContain("Transfer created successfully");
      expect(postData).toHaveBeenCalledTimes(1);
    });

    it("enforces a rolling 24h aggregate cap", async () => {
      let now = 1_000_000;
      const svc = service(
        { NEWLINE_TRANSFER_MAX_USD: "600", NEWLINE_TRANSFER_DAILY_MAX_USD: "1000" },
        () => now,
      );

      await svc.createTransfer(payload({ usd_transfer_amount: "600" }), approve);
      const blocked = await svc.createTransfer(
        payload({ usd_transfer_amount: "500" }),
        approve,
      );
      now += 24 * 60 * 60 * 1000 + 1;
      const afterWindow = await svc.createTransfer(
        payload({ usd_transfer_amount: "500" }),
        approve,
      );

      expect(blocked.content[0].text).toContain("rolling 24h limit");
      expect(afterWindow.content[0].text).toContain("Transfer created successfully");
      expect(postData).toHaveBeenCalledTimes(2);
    });

    it("starts the 24h window when the transfer is approved, not when it was requested", async () => {
      let now = 1_000_000;
      const svc = service(
        { NEWLINE_TRANSFER_MAX_USD: "1000", NEWLINE_TRANSFER_DAILY_MAX_USD: "1000" },
        () => now,
      );
      const slowApprove = jest.fn(async () => {
        now += 60 * 60 * 1000;
        return "approved" as const;
      });

      await svc.createTransfer(payload({ usd_transfer_amount: "1000" }), slowApprove);
      now += 23 * 60 * 60 * 1000 + 1;
      const result = await svc.createTransfer(
        payload({ usd_transfer_amount: "1" }),
        approve,
      );

      expect(result.content[0].text).toContain("rolling 24h limit");
    });

    it("does not count declined transfers towards the aggregate cap", async () => {
      const svc = service({
        NEWLINE_TRANSFER_MAX_USD: "1000",
        NEWLINE_TRANSFER_DAILY_MAX_USD: "1000",
      });
      const decline = jest.fn().mockResolvedValue("declined");

      await svc.createTransfer(payload({ usd_transfer_amount: "1000" }), decline);
      const result = await svc.createTransfer(
        payload({ usd_transfer_amount: "1000" }),
        approve,
      );

      expect(result.content[0].text).toContain("Transfer created successfully");
    });
  });

  describe("destination and request validation", () => {
    it("rejects a destination outside the operator allowlist", async () => {
      const svc = service({
        NEWLINE_TRANSFER_ALLOWED_DESTINATION_UIDS: "dest-123, dest-456",
      });

      const blocked = await svc.createTransfer(
        payload({ destination_synthetic_account_uid: "attacker-uid" }),
        approve,
      );
      const allowed = await svc.createTransfer(
        payload({ destination_synthetic_account_uid: "dest-456" }),
        approve,
      );

      expect(blocked.content[0].text).toContain("allowlist");
      expect(allowed.content[0].text).toContain("Transfer created successfully");
      expect(postData).toHaveBeenCalledTimes(1);
    });

    it("rejects a transfer to the source account", async () => {
      const result = await service().createTransfer(
        payload({ destination_synthetic_account_uid: "source-123" }),
        approve,
      );

      expect(postData).not.toHaveBeenCalled();
      expect(result.content[0].text).toContain("must be different");
    });

    it("rejects reuse of an external_uid", async () => {
      const svc = service();
      const first = payload();

      await svc.createTransfer(first, approve);
      const replay = await svc.createTransfer({ ...first }, approve);

      expect(postData).toHaveBeenCalledTimes(1);
      expect(replay.content[0].text).toContain("external_uid must be unique");
    });

    it("rejects an oversized external_uid", async () => {
      const result = await service().createTransfer(
        payload({ external_uid: "x".repeat(256) }),
        approve,
      );

      expect(postData).not.toHaveBeenCalled();
      expect(result.content[0].text).toContain("external_uid must be 1-255");
    });

    it("rejects a transfer that specifies more than one rail", async () => {
      const result = await service().createTransfer(
        payload({ wire: { wire_instructions: "x" }, instant_payment: {} }),
        approve,
      );

      expect(postData).not.toHaveBeenCalled();
      expect(result.content[0].text).toContain("at most one");
    });
  });

  describe("configuration", () => {
    it("refuses to disable human approval without a destination allowlist", () => {
      expect(() =>
        loadTransferGuardrailConfig({ NEWLINE_TRANSFER_HUMAN_CONFIRMATION: "disabled" }),
      ).toThrow("requires NEWLINE_TRANSFER_ALLOWED_DESTINATION_UIDS");
    });

    it.each([
      ["NEWLINE_TRANSFER_ALLOWED_DESTINATION_UIDS", " , ,"],
      ["NEWLINE_TRANSFER_MAX_USD", "-5"],
      ["NEWLINE_TRANSFER_DAILY_MAX_USD", "lots"],
      ["NEWLINE_TRANSFER_HUMAN_CONFIRMATION", "maybe"],
    ])("rejects invalid %s=%p", (name, value) => {
      expect(() => loadTransferGuardrailConfig({ [name]: value })).toThrow(name);
    });

    it("uses the defaults when settings are blank", () => {
      const config = loadTransferGuardrailConfig({
        NEWLINE_TRANSFER_MAX_USD: "",
        NEWLINE_TRANSFER_DAILY_MAX_USD: " ",
        NEWLINE_TRANSFER_HUMAN_CONFIRMATION: "",
        NEWLINE_TRANSFER_ALLOWED_DESTINATION_UIDS: "",
      });

      expect(config).toMatchObject({
        maxTransferCents: 100000,
        maxDailyCents: 500000,
        allowedDestinationUids: null,
        requireHumanConfirmation: true,
      });
    });

    it("allows unattended transfers only to allowlisted destinations when approval is disabled", async () => {
      const svc = service({
        NEWLINE_TRANSFER_HUMAN_CONFIRMATION: "disabled",
        NEWLINE_TRANSFER_ALLOWED_DESTINATION_UIDS: "dest-123",
      });

      const allowed = await svc.createTransfer(payload());
      const blocked = await svc.createTransfer(
        payload({ destination_synthetic_account_uid: "attacker-uid" }),
      );

      expect(allowed.content[0].text).toContain("Transfer created successfully");
      expect(blocked.content[0].text).toContain("allowlist");
      expect(postData).toHaveBeenCalledTimes(1);
    });
  });

  describe("MCP tool registration", () => {
    async function connect(elicitationAnswer?: Record<string, unknown>) {
      const server = new McpServer({ name: "newline", version: "test" });
      service().register(server);
      const client = new Client(
        { name: "test-client", version: "1.0.0" },
        { capabilities: elicitationAnswer ? { elicitation: { form: {} } } : {} },
      );
      const elicit = jest.fn().mockResolvedValue(elicitationAnswer);
      if (elicitationAnswer) {
        client.setRequestHandler(ElicitRequestSchema, elicit);
      }
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      await Promise.all([
        server.connect(serverTransport),
        client.connect(clientTransport),
      ]);
      return { client, elicit };
    }

    it("marks the tool as destructive", async () => {
      const { client } = await connect();

      const { tools } = await client.listTools();
      const tool = tools.find((t) => t.name === "create-newline-transfer");

      expect(tool?.annotations).toMatchObject({
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
      });
    });

    it("does not move funds when the client cannot ask the user", async () => {
      const { client } = await connect();

      const result: any = await client.callTool({
        name: "create-newline-transfer",
        arguments: payload(),
      });

      expect(postData).not.toHaveBeenCalled();
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain(
        "Client does not support form elicitation",
      );
    });

    it("does not move funds when the user declines the elicitation", async () => {
      const { client, elicit } = await connect({ action: "decline" });

      const result: any = await client.callTool({
        name: "create-newline-transfer",
        arguments: payload(),
      });

      expect(elicit).toHaveBeenCalledTimes(1);
      expect(postData).not.toHaveBeenCalled();
      expect(result.content[0].text).toContain("did not approve");
    });

    it("moves funds only after the user approves the elicitation", async () => {
      const { client, elicit } = await connect({
        action: "accept",
        content: { approve: true },
      });

      const result: any = await client.callTool({
        name: "create-newline-transfer",
        arguments: payload({ usd_transfer_amount: "12.34" }),
      });

      expect(elicit.mock.calls[0][0].params.message).toContain("12.34 USD");
      expect(postData).toHaveBeenCalledTimes(1);
      expect(result.content[0].text).toContain("Transfer created successfully");
    });

    it("does not move funds when the tool call is cancelled during approval", async () => {
      const { client, elicit } = await connect({
        action: "accept",
        content: { approve: true },
      });
      const controller = new AbortController();
      elicit.mockImplementation(async () => {
        controller.abort();
        await new Promise((resolve) => setTimeout(resolve, 20));
        return { action: "accept", content: { approve: true } };
      });

      await expect(
        client.callTool(
          { name: "create-newline-transfer", arguments: payload() },
          undefined,
          { signal: controller.signal },
        ),
      ).rejects.toThrow();
      await new Promise((resolve) => setTimeout(resolve, 50));

      expect(postData).not.toHaveBeenCalled();
    });

    it("describes the approval prompt only when it is enabled", async () => {
      const server = new McpServer({ name: "newline", version: "test" });
      service({
        NEWLINE_TRANSFER_HUMAN_CONFIRMATION: "disabled",
        NEWLINE_TRANSFER_ALLOWED_DESTINATION_UIDS: "dest-123",
      }).register(server);
      const client = new Client({ name: "test-client", version: "1.0.0" });
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      await Promise.all([
        server.connect(serverTransport),
        client.connect(clientTransport),
      ]);

      const { tools } = await client.listTools();
      const tool = tools.find((t) => t.name === "create-newline-transfer");

      expect(tool?.description).toContain("without a per-transfer approval prompt");
    });

    it("rejects a malformed amount at the tool schema", async () => {
      const { client } = await connect({
        action: "accept",
        content: { approve: true },
      });

      const result: any = await client.callTool({
        name: "create-newline-transfer",
        arguments: payload({ usd_transfer_amount: "-500" }),
      });

      expect(postData).not.toHaveBeenCalled();
      expect(result.isError).toBe(true);
    });
  });
});
