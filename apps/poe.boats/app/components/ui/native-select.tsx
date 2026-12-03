import type * as React from "react";
import { cn } from "~/lib/utils";

/** The browser's own select, for compact controls such as table column filters. */
function NativeSelect({ className, ...props }: React.ComponentProps<"select">) {
    return (
        <select
            data-slot="native-select"
            className={cn(
                "rounded-md border border-input bg-background text-foreground",
                className,
            )}
            {...props}
        />
    );
}

export { NativeSelect };
