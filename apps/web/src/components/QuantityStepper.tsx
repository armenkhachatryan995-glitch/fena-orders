interface Props {
  /** Used in the button labels: "Increase quantity of Desk Lamp". */
  productName: string;
  quantity: number;
  /** The "+" button stops here. */
  max: number;
  onChange: (quantity: number) => void;
}

/** Minus, the quantity, plus. Going below 1 removes the product (quantity 0). */
export function QuantityStepper({ productName, quantity, max, onChange }: Props) {
  return (
    <div className="stepper" role="group" aria-label={`Quantity of ${productName}`}>
      <button
        type="button"
        className="stepper-button"
        aria-label={`Decrease quantity of ${productName}`}
        onClick={() => onChange(quantity - 1)}
      >
        −
      </button>
      <span className="stepper-value numeric" aria-live="polite">
        {quantity}
      </span>
      <button
        type="button"
        className="stepper-button"
        aria-label={`Increase quantity of ${productName}`}
        disabled={quantity >= max}
        onClick={() => onChange(quantity + 1)}
      >
        +
      </button>
    </div>
  );
}
