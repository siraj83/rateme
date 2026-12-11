# Release freeze review

The reviewed baseline is commit `c8f862220fffb480450f71201ffeabefe85df51f` and tree `1ce9d385caff755a87cf33216c119faf229ac167`. See [project continuity](project-continuity.md), [the owner checklist](owner-clean-launch.md) and [the cutover runbook](production-cutover-runbook.md).

Review the stacked changes in dependency order: #1, #7, #9, #11, #12, #13 and #14. Incorporate #10 and the latest continuity evidence. Verify the assembly in a review branch before advancing any live release ref. The stack alone does not contain the missing-cgroup-usage fix, its regression test, the final acceptance workflow or the owner Clean Launch checklist. Include the assembled candidate history, then compare the resulting tree against the qualified tree. Stop on unexplained differences. Record the qualification evidence in Issue #6.

The synthetic fixture cleanup preserves platform administrators, plans and prices, platform settings and branding, Storage configuration and current Storage bytes. The operator must review the exact inventory of excluded synthetic restaurants and dependent data. Prepare a verified encrypted recovery checkpoint and off-host custody before migrations or cleanup. Use schema-compatible forward recovery with writes frozen if acceptance fails.
