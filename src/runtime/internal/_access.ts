import { HTTPError } from "h3";
import type { RuleHandler } from "h3/rules";

export function hasRouteAccess(
  access: false | "internal" | "external" | undefined,
  isSubrequest: boolean
): boolean {
  return (
    !access || (access === "internal" && isSubrequest) || (access === "external" && !isSubrequest)
  );
}

export const access: RuleHandler<"access"> = {
  order: -2,
  restricting: true,
  handler: (matched) => (event) => {
    if (!hasRouteAccess(matched.options, event.req.context?.isSubrequest === true)) {
      throw new HTTPError({ status: 404 });
    }
  },
};
