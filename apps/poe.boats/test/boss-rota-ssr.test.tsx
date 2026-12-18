import { renderToString } from "react-dom/server";
import { expect, it, vi } from "vite-plus/test";
import { BossRotaOverview } from "~/components/boss-rota-tracker";

vi.mock("~/lib/auth.client", () => ({ authClient: undefined }));

it("renders the rota overview when the server bundle omits browser authentication", () => {
    expect(
        renderToString(<BossRotaOverview league="Standard" link={() => "/1/boss-rota"} />),
    ).toContain("Your rotas");
});
