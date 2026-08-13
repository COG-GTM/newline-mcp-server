import TransfersService from "../transfers.js";
import {
  TransferGuardrails,
  TransferGuardrailsConfig,
} from "../transfer_guardrails.js";

// Mock the fetch module
jest.mock("../fetch", () => ({
  fetchData: jest.fn(),
  postData: jest.fn(),
}));

import { fetchData, postData } from "../fetch.js";

describe("TransfersService Unit Tests", () => {
  let transfersService: TransfersService;
  const mockBaseUrl = "https://test.example.com/api/v1";
  const mockAuthToken = "mock-auth-token";

  const guardrailsConfig = (
    overrides: Partial<TransferGuardrailsConfig> = {},
  ): TransferGuardrailsConfig => ({
    maxTransferCents: 100_000,
    maxSessionTransferCents: 500_000,
    destinationAllowlist: null,
    approvalMode: "token",
    approvalToken: "operator-secret",
    ...overrides,
  });

  const serviceWith = (overrides: Partial<TransferGuardrailsConfig> = {}) =>
    new TransfersService(
      mockBaseUrl,
      mockAuthToken,
      new TransferGuardrails(guardrailsConfig(overrides)),
    );

  beforeEach(() => {
    jest.clearAllMocks();
    transfersService = serviceWith();
  });

  describe("listTransfers", () => {
    it("should return formatted transfers when data is available", async () => {
      const mockResponse = {
        total_count: 1,
        count: 1,
        limit: 5,
        offset: 0,
        data: [
          {
            uid: "test-transfer-uid",
            external_uid: "external-123",
            initiating_customer_uid: "customer-123",
            destination_customer_uid: "dest-customer-123",
            source_synthetic_account_uid: "source-123",
            destination_synthetic_account_uid: "dest-123",
            usd_transfer_amount: "100.00",
            created_at: "2023-01-01T00:00:00Z",
            status: "completed",
            initiator_type: "individual",
            transaction_uids: ["txn-1", "txn-2"],
            wire: null,
            ach: null,
            instant_payment: null,
          },
        ],
      };
      (fetchData as jest.Mock).mockResolvedValue(mockResponse);

      const result = await transfersService.listTransfers();

      expect(fetchData).toHaveBeenCalledWith(
        "https://test.example.com/api/v1/transfers?sort=created_at_desc&limit=5",
        "mock-auth-token",
      );
      expect(result.content[0].type).toBe("text");
      expect(result.content[0].text).toContain("Transfers:");
      expect(result.content[0].text).toContain("test-transfer-uid");
    });

    it("should handle null response from API", async () => {
      (fetchData as jest.Mock).mockResolvedValue(null);

      const result = await transfersService.listTransfers();

      expect(result.content[0].text).toBe("Failed to retrieve transfers");
    });

    it("should handle empty transfers list", async () => {
      const mockResponse = {
        total_count: 0,
        count: 0,
        limit: 5,
        offset: 0,
        data: [],
      };
      (fetchData as jest.Mock).mockResolvedValue(mockResponse);

      const result = await transfersService.listTransfers();

      expect(result.content[0].text).toBe("No transfers found");
    });
  });

  describe("getTransfer", () => {
    const testUid = "test-transfer-uid";

    it("should return formatted transfer when found", async () => {
      const mockResponse = {
        uid: testUid,
        external_uid: "external-123",
        initiating_customer_uid: "customer-123",
        destination_customer_uid: "dest-customer-123",
        source_synthetic_account_uid: "source-123",
        destination_synthetic_account_uid: "dest-123",
        usd_transfer_amount: "100.00",
        created_at: "2023-01-01T00:00:00Z",
        status: "completed",
        initiator_type: "individual",
        transaction_uids: ["txn-1"],
        wire: null,
        ach: null,
        instant_payment: null,
      };
      (fetchData as jest.Mock).mockResolvedValue(mockResponse);

      const result = await transfersService.getTransfer(testUid);

      expect(fetchData).toHaveBeenCalledWith(
        `https://test.example.com/api/v1/transfers/${testUid}`,
        "mock-auth-token",
      );
      expect(result.content[0].text).toContain("Transfers:");
    });

    it("should handle transfer not found", async () => {
      (fetchData as jest.Mock).mockResolvedValue(null);

      const result = await transfersService.getTransfer(testUid);

      expect(result.content[0].text).toBe("Failed to retrieve transfer");
    });
  });

  describe("createTransfer", () => {
    const mockPayload = {
      external_uid: "external-123",
      initiating_customer_uid: "customer-123",
      initiator_type: "individual",
      source_synthetic_account_uid: "source-123",
      destination_synthetic_account_uid: "dest-123",
      usd_transfer_amount: "100.00",
    };
    const approvedPayload = {
      ...mockPayload,
      confirmation_token: "operator-secret",
    };

    it("should create transfer successfully", async () => {
      const mockResponse = {
        uid: "new-transfer-uid",
        external_uid: "external-123",
        initiating_customer_uid: "customer-123",
        destination_customer_uid: "dest-customer-123",
        source_synthetic_account_uid: "source-123",
        destination_synthetic_account_uid: "dest-123",
        usd_transfer_amount: "100.00",
        created_at: "2023-01-01T00:00:00Z",
        status: "pending",
        initiator_type: "individual",
        transaction_uids: [],
        wire: null,
        ach: null,
        instant_payment: null,
      };
      (postData as jest.Mock).mockResolvedValue(mockResponse);

      const result = await transfersService.createTransfer(approvedPayload);

      expect(postData).toHaveBeenCalledWith(
        "https://test.example.com/api/v1/transfers",
        "mock-auth-token",
        mockPayload,
      );
      expect(result.content[0].text).toContain("Transfer created successfully");
    });

    it("should handle null response from API", async () => {
      (postData as jest.Mock).mockResolvedValue(null);

      const result = await transfersService.createTransfer(approvedPayload);

      expect(result.content[0].text).toBe("Failed to create transfer");
    });

    it("should handle API errors", async () => {
      const mockError = new Error("API Error");
      (postData as jest.Mock).mockRejectedValue(mockError);

      const result = await transfersService.createTransfer(approvedPayload);

      expect(result.content[0].text).toContain("Failed to create transfer");
    });
  });

  describe("createTransfer guardrails", () => {
    const basePayload = {
      external_uid: "external-123",
      initiating_customer_uid: "customer-123",
      initiator_type: "individual",
      source_synthetic_account_uid: "source-123",
      destination_synthetic_account_uid: "dest-123",
      usd_transfer_amount: "100.00",
      confirmation_token: "operator-secret",
    };

    const successResponse = {
      uid: "new-transfer-uid",
      external_uid: "external-123",
      initiating_customer_uid: "customer-123",
      destination_customer_uid: "dest-customer-123",
      source_synthetic_account_uid: "source-123",
      destination_synthetic_account_uid: "dest-123",
      usd_transfer_amount: "100.00",
      created_at: "2023-01-01T00:00:00Z",
      status: "pending",
      initiator_type: "individual",
      transaction_uids: [],
      wire: null,
      ach: null,
      instant_payment: null,
    };

    it("should block a transfer with no confirmation token", async () => {
      const { confirmation_token, ...unapproved } = basePayload;

      const result = await transfersService.createTransfer(unapproved);

      expect(postData).not.toHaveBeenCalled();
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain("requires human approval");
    });

    it("should block a transfer with a wrong confirmation token", async () => {
      const result = await transfersService.createTransfer({
        ...basePayload,
        confirmation_token: "guessed",
      });

      expect(postData).not.toHaveBeenCalled();
      expect(result.content[0].text).toContain("does not match");
    });

    it("should block transfers entirely when no approval token is configured", async () => {
      const service = serviceWith({ approvalToken: null });

      const result = await service.createTransfer(basePayload);

      expect(postData).not.toHaveBeenCalled();
      expect(result.content[0].text).toContain(
        "no NEWLINE_TRANSFER_APPROVAL_TOKEN is configured",
      );
    });

    it("should block an amount above the per-transfer cap", async () => {
      const result = await transfersService.createTransfer({
        ...basePayload,
        usd_transfer_amount: "1000.01",
      });

      expect(postData).not.toHaveBeenCalled();
      expect(result.content[0].text).toContain("per-transfer cap");
    });

    it.each(["-50.00", "0", "1e6", "100.005", "abc", ""])(
      "should reject malformed amount %p",
      async (amount) => {
        const result = await transfersService.createTransfer({
          ...basePayload,
          usd_transfer_amount: amount,
        });

        expect(postData).not.toHaveBeenCalled();
        expect(result.isError).toBe(true);
      },
    );

    it("should block a destination outside the allowlist", async () => {
      const service = serviceWith({
        destinationAllowlist: new Set(["payroll-account"]),
      });

      const result = await service.createTransfer(basePayload);

      expect(postData).not.toHaveBeenCalled();
      expect(result.content[0].text).toContain("not in");
    });

    it("should allow an allowlisted destination", async () => {
      (postData as jest.Mock).mockResolvedValue(successResponse);
      const service = serviceWith({
        destinationAllowlist: new Set(["dest-123"]),
      });

      const result = await service.createTransfer(basePayload);

      expect(postData).toHaveBeenCalled();
      expect(result.content[0].text).toContain("Transfer created successfully");
    });

    it("should enforce the session cap across transfers", async () => {
      (postData as jest.Mock).mockResolvedValue(successResponse);
      const service = serviceWith({ maxSessionTransferCents: 15_000 });

      const first = await service.createTransfer(basePayload);
      const second = await service.createTransfer({
        ...basePayload,
        external_uid: "external-124",
      });

      expect(first.content[0].text).toContain("Transfer created successfully");
      expect(second.content[0].text).toContain("session cap");
      expect(postData).toHaveBeenCalledTimes(1);
    });

    it("should reject a reused external_uid", async () => {
      (postData as jest.Mock).mockResolvedValue(successResponse);

      await transfersService.createTransfer(basePayload);
      const replay = await transfersService.createTransfer(basePayload);

      expect(postData).toHaveBeenCalledTimes(1);
      expect(replay.content[0].text).toContain("already used in this session");
    });

    it("should not forward the confirmation token upstream", async () => {
      (postData as jest.Mock).mockResolvedValue(successResponse);

      await transfersService.createTransfer(basePayload);

      const sentBody = (postData as jest.Mock).mock.calls[0][2];
      expect(sentBody).not.toHaveProperty("confirmation_token");
    });

    it("should skip approval when approvals are disabled but keep caps", async () => {
      (postData as jest.Mock).mockResolvedValue(successResponse);
      const service = serviceWith({
        approvalMode: "none",
        approvalToken: null,
      });
      const { confirmation_token, ...unapproved } = basePayload;

      const ok = await service.createTransfer(unapproved);
      const tooBig = await service.createTransfer({
        ...unapproved,
        external_uid: "external-124",
        usd_transfer_amount: "5000.00",
      });

      expect(ok.content[0].text).toContain("Transfer created successfully");
      expect(tooBig.content[0].text).toContain("per-transfer cap");
    });
  });

  it("should construct TransfersService instance with config", () => {
    expect(transfersService).toBeInstanceOf(TransfersService);
  });
});
