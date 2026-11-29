import { expect, test } from "@playwright/test";

test("keyboard inspection of a recombinator base preserves selection", async ({ page }) => {
    await page.goto("/1/recombinator");
    const picker = page.getByRole("combobox", { name: "Item 1 base", exact: true });
    await picker.fill("Despot Axe");
    await picker.press("ArrowDown");
    const tooltip = page.getByRole("tooltip");
    await expect(tooltip).toContainText("Despot Axe");
    await expect(tooltip).toContainText("Requires level");
    await picker.press("Enter");
    await expect(picker).toHaveValue(/Despot Axe/);
    await expect(page.getByRole("listbox")).toBeHidden();
});

test("an idol keeps its modifiers when picked and saved in the planner", async ({ page }) => {
    await page.goto("/1/idol-planner");
    await page.getByRole("button", { name: "Create", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Create Idol" });
    await dialog.getByRole("combobox", { name: "Base Type" }).click();
    await page.getByRole("option", { name: "Unique Idols" }).click();
    await dialog.getByRole("combobox", { name: "Select a unique idol..." }).click();
    const eye = page.getByRole("option", { name: /Eye of the Djinn/ });
    await eye.hover();
    const tooltip = page.getByRole("tooltip");
    await expect(tooltip).toHaveAttribute("data-rarity", "unique");
    await expect(tooltip).toContainText("increased Maps found in Area");
    await eye.click();
    await dialog.getByRole("button", { name: "Save", exact: true }).click();
    await page.getByText("Eye of the Djinn", { exact: true }).first().hover();
    await expect(tooltip).toContainText("Item level");
    await expect(tooltip).toContainText("increased Maps found in Area");
});
