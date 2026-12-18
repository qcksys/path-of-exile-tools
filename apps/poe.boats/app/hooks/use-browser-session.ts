import { authClient } from "~/lib/auth.client";

// React Router omits .client modules on the server. Match the browser's initial pending state.
export const useBrowserSession: () => {
    data: { user: { id: string } } | null;
    isPending: boolean;
} = authClient?.useSession ?? (() => ({ data: null, isPending: true }));
