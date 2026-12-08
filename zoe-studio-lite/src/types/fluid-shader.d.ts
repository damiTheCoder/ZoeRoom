declare module "fluid-shader" {
  export type FluidShaderColor = string | [number, number, number];

  export interface FluidShaderOptions {
    preset?: string;
    colors?: string | FluidShaderColor[];
    speed?: number;
    grain?: number;
    warp?: number;
    interaction?: number;
    mouseEase?: number;
  }

  export class FluidShader {
    constructor(canvas: HTMLCanvasElement, options?: FluidShaderOptions);
    setOptions(options?: FluidShaderOptions): void;
    destroy(): void;
  }

  export class FluidShaderElement extends HTMLElement {}
}
