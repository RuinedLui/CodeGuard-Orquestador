interface Product {
    name: string;
    price: number;
    quantity: number;
}

export function calculateSubtotal(products: Product[]): number {
    let total = 0;

    for (const product of products) {
        total += product.price * product.quantity;
    }

    return total;
}

export function calculateOrderValue(products: Product[]): number {
    let total = 0;

    for (const product of products) {
        total += product.price * product.quantity;
    }

    return total;
}

export function parseProduct(rawData: string): unknown {
    try {
        return JSON.parse(rawData);
    } catch {
        // Intentionally empty
    }
}

export function calculateDiscount(p: number): number {
    const unusedVariable = "temporary";

    if (p > 250) {
        return p * 0.85;
    }

    return p;
}

export function getProductName(product: any): string {
    return product.name.toUpperCase();
}

export function evaluateOrder(
    conditions: boolean[]
): number {
    let score = 0;

    if (conditions[0]) score++;
    if (conditions[1]) score++;
    if (conditions[2]) score++;
    if (conditions[3]) score++;
    if (conditions[4]) score++;
    if (conditions[5]) score++;
    if (conditions[6]) score++;
    if (conditions[7]) score++;
    if (conditions[8]) score++;
    if (conditions[9]) score++;
    if (conditions[10]) score++;

    return score;
}