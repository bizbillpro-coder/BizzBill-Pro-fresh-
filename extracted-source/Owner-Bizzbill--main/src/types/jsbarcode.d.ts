declare module 'jsbarcode' {
  interface JsBarcodeOptions {
    format?: string;
    displayValue?: boolean;
    margin?: number;
    height?: number;
    width?: number;
    lineColor?: string;
    background?: string;
  }

  function JsBarcode(
    element: HTMLCanvasElement | SVGElement,
    value: string,
    options?: JsBarcodeOptions
  ): void;

  export default JsBarcode;
}
