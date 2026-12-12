/** Standard uses the provider's default on both the fee and create endpoints. */
export function ghtkTransport(serviceCode: string | undefined) {
  switch (serviceCode) {
    case 'GHTK_ROAD':
      return 'road';
    case 'GHTK_FLY':
      return 'fly';
    case 'GHTK_STANDARD':
      return null;
    default:
      return undefined;
  }
}
