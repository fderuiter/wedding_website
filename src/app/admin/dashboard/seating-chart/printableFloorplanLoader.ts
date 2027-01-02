export type PrintableFloorplanComponent =
  typeof import('@/features/seating/components/PrintableFloorplan').PrintableFloorplan;

let cachedPrintableFloorplan: PrintableFloorplanComponent | null = null;
let printableFloorplanLoadPromise: Promise<PrintableFloorplanComponent> | null = null;

export function getCachedPrintableFloorplan(): PrintableFloorplanComponent | null {
  return cachedPrintableFloorplan;
}

export function loadPrintableFloorplan(): Promise<PrintableFloorplanComponent> {
  if (cachedPrintableFloorplan) {
    return Promise.resolve(cachedPrintableFloorplan);
  }
  if (!printableFloorplanLoadPromise) {
    printableFloorplanLoadPromise = import('@/features/seating/components/PrintableFloorplan')
      .then((mod) => {
        cachedPrintableFloorplan = mod.PrintableFloorplan;
        return mod.PrintableFloorplan;
      })
      .catch((err) => {
        printableFloorplanLoadPromise = null;
        throw err;
      });
  }
  return printableFloorplanLoadPromise;
}
