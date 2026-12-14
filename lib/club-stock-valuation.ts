export type StockValuationProduct = {
  id: string;
  name: string;
  stockTracked: boolean;
  sellPriceMinor: number;
  costPriceMinor?: number;
  costExVatVerified?: boolean;
  currency: string;
  taxCode?: string;
};

export type StockValuationBalance = { productId: string; onHand: number };

export function calculateStockValuation(
  products: StockValuationProduct[],
  balances: StockValuationBalance[],
) {
  const byId = new Map(products.map(product => [product.id, product]));
  const quantities = new Map<string, number>();
  let incompleteStockRecords = 0;
  for (const balance of balances) {
    if (!Number.isSafeInteger(balance.onHand)) {
      incompleteStockRecords++;
      continue;
    }
    quantities.set(balance.productId, (quantities.get(balance.productId) ?? 0) + balance.onHand);
  }

  let costValueMinor = 0;
  let retailValueExVatMinor = 0;
  let missingCostProducts = 0;
  let unverifiedCostBasisProducts = 0;
  let unknownVatProducts = 0;
  let negativeStockProducts = 0;
  let positiveStockProducts = 0;
  let incompleteRetailPriceProducts = 0;
  let marginComplete = true;

  for (const [productId, quantity] of quantities) {
    if (quantity === 0) continue;
    const product = byId.get(productId);
    if (!product || !product.stockTracked || product.currency !== "GBP") {
      incompleteStockRecords++;
      marginComplete = false;
      continue;
    }
    if (quantity < 0) {
      negativeStockProducts++;
      marginComplete = false;
      continue;
    }
    positiveStockProducts++;

    if (product.costPriceMinor === undefined || !Number.isSafeInteger(product.costPriceMinor)) {
      missingCostProducts++;
      marginComplete = false;
    } else if (!product.costExVatVerified) {
      unverifiedCostBasisProducts++;
      marginComplete = false;
    } else {
      // Supplier trade costs in the catalogue are recorded excluding VAT.
      costValueMinor += product.costPriceMinor * quantity;
    }

    const vatRate = parseExplicitVatRate(product.taxCode);
    if (vatRate === undefined) {
      unknownVatProducts++;
      marginComplete = false;
    } else if (!Number.isSafeInteger(product.sellPriceMinor) || product.sellPriceMinor < 0) {
      incompleteRetailPriceProducts++;
      marginComplete = false;
    } else {
      // Shop prices are customer-facing VAT-inclusive amounts. Convert to ex-VAT
      // before comparing with the catalogue's ex-VAT supplier cost.
      retailValueExVatMinor += Math.round((product.sellPriceMinor * quantity) / (1 + vatRate));
    }
  }

  const potentialGrossProfitMinor = marginComplete ? retailValueExVatMinor - costValueMinor : undefined;
  const potentialGrossMarginPercent = potentialGrossProfitMinor !== undefined && retailValueExVatMinor > 0
    ? (potentialGrossProfitMinor / retailValueExVatMinor) * 100
    : undefined;
  return {
    costValueMinor,
    retailValueExVatMinor,
    potentialGrossProfitMinor,
    potentialGrossMarginPercent,
    missingCostProducts,
    unverifiedCostBasisProducts,
    unknownVatProducts,
    negativeStockProducts,
    incompleteStockRecords,
    incompleteRetailPriceProducts,
    positiveStockProducts,
  };
}

function parseExplicitVatRate(code?: string): number | undefined {
  if (!code) return undefined;
  const match = /^vat:(0|5|20)(?:\.0+)?$/i.exec(code.trim());
  return match ? Number(match[1]) / 100 : undefined;
}
