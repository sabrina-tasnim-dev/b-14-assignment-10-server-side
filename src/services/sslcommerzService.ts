const STORE_ID = process.env.SSLCOMMERZ_STORE_ID;
const STORE_PASSWORD = process.env.SSLCOMMERZ_STORE_PASSWORD;
const IS_LIVE = process.env.SSLCOMMERZ_IS_LIVE === "true";

const GATEWAY_BASE_URL = IS_LIVE
  ? "https://securepay.sslcommerz.com"
  : "https://sandbox.sslcommerz.com";

const SESSION_URL = `${GATEWAY_BASE_URL}/gwprocess/v4/api.php`;
const VALIDATION_URL = `${GATEWAY_BASE_URL}/validator/api/validationserverAPI.php`;

export type CheckoutSessionInput = {
  tranId: string;
  totalAmount: number;
  customerName: string;
  customerEmail: string;
  customerAddress: string;
  productName: string;
  productCategory: string;
  itemCount: number;
  successUrl: string;
  failUrl: string;
  cancelUrl: string;
  ipnUrl: string;
  valueA: string;
};

// Raised when the gateway call for a checkout session does not produce a
// usable session. `kind` separates an explicit gateway rejection (the
// session was NOT created, so a new tran_id is safe) from an unknown
// outcome (timeout, HTTP 5xx, non-JSON body — the session may or may not
// exist, so the caller must NOT risk creating a second session).
export class SSLCommerzSessionError extends Error {
  readonly kind: "rejected" | "unknown";

  constructor(message: string, kind: "rejected" | "unknown") {
    super(message);
    this.name = "SSLCommerzSessionError";
    this.kind = kind;
  }
}

export type TransactionValidation = {
  status?: string;
  tran_id?: string;
  val_id?: string;
  amount?: string | number;
  currency?: string;
  card_type?: string;
  card_brand?: string;
  payment_type?: string;
  [key: string]: unknown;
};

function requireCredentials(): { storeId: string; storePassword: string } {
  if (!STORE_ID || !STORE_PASSWORD) {
    throw new Error("SSLCommerz credentials are not configured");
  }

  return { storeId: STORE_ID, storePassword: STORE_PASSWORD };
}

// POSTs the session form to the SSLCommerz gateway and returns the
// customer-facing checkout URL. Credentials never leave this server.
export async function createCheckoutSession(
  input: CheckoutSessionInput
): Promise<string> {
  const { storeId, storePassword } = requireCredentials();

  const body = new URLSearchParams({
    store_id: storeId,
    store_passwd: storePassword,
    total_amount: input.totalAmount.toFixed(2),
    currency: "BDT",
    tran_id: input.tranId,
    success_url: input.successUrl,
    fail_url: input.failUrl,
    cancel_url: input.cancelUrl,
    ipn_url: input.ipnUrl,
    cus_name: input.customerName,
    cus_email: input.customerEmail,
    cus_phone: "N/A",
    cus_add1: input.customerAddress,
    cus_city: "Dhaka",
    cus_country: "Bangladesh",
    shipping_method: "NO",
    num_of_item: String(Math.max(1, input.itemCount)),
    product_name: input.productName,
    product_category: input.productCategory,
    product_profile: "non-physical-goods",
    emi_option: "0",
    value_a: input.valueA,
  });

  let response: Response;

  try {
    response = await fetch(SESSION_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body,
    });
  } catch (error) {
    // No answer from the gateway: outcome unknown.
    throw new SSLCommerzSessionError(
      `SSLCommerz session request failed: ${
        error instanceof Error ? error.message : String(error)
      }`,
      "unknown"
    );
  }

  if (!response.ok) {
    // 5xx means the gateway did not confirm anything. 4xx is an explicit
    // rejection of this request, so no session was created.
    const kind = response.status >= 500 ? "unknown" : "rejected";
    throw new SSLCommerzSessionError(
      `SSLCommerz session request failed with status ${response.status}`,
      kind
    );
  }

  let result: {
    status?: string;
    GatewayPageURL?: string;
    failedreason?: string;
  };

  try {
    result = (await response.json()) as typeof result;
  } catch {
    throw new SSLCommerzSessionError(
      "SSLCommerz returned a non-JSON response",
      "unknown"
    );
  }

  if (result.status !== "SUCCESS" || !result.GatewayPageURL) {
    throw new SSLCommerzSessionError(
      result.failedreason || "SSLCommerz session creation failed",
      "rejected"
    );
  }

  return result.GatewayPageURL;
}

// Server-side transaction validation. This is the only way a payment is
// ever confirmed — browser redirects and IPN payloads are never trusted.
export async function validateTransaction(
  valId: string
): Promise<TransactionValidation> {
  const { storeId, storePassword } = requireCredentials();

  const body = new URLSearchParams({
    val_id: valId,
    store_id: storeId,
    store_passwd: storePassword,
    format: "json",
  });

  const response = await fetch(VALIDATION_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
  });

  if (!response.ok) {
    throw new Error(
      `SSLCommerz validation request failed with status ${response.status}`
    );
  }

  return (await response.json()) as TransactionValidation;
}
