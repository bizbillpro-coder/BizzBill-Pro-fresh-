declare module 'jsbarcode' {
  interface JsBarcodeOptions {
    format?: string;
    displayValue?: boolean;
    margin?: number;
    height?: number;
    width?: number;
    fontSize?: number;
    textMargin?: number;
    font?: string;
    fontOptions?: string;
    textAlign?: string;
    textPosition?: string;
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
