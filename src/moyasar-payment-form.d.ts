/** The package ships types that its own "exports" map hides; this is all the app uses. */
declare module "moyasar-payment-form" {
  const Moyasar: { init(config: Record<string, unknown>): void };
  export default Moyasar;
}
