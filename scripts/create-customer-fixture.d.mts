export function createExistingCustomerFixture(
  destination: string,
): Promise<{
  destination: string;
  commitCount: number;
  head: string;
}>;
