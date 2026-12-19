namespace Vietstar.Operations;

/// <summary>
/// The module's permission codes (increments 06.1 and 06.2). Each is also in the central catalog of the identity module, which is
/// what makes it grantable; a code missing there never authorizes (ADR 0012, point 6). The comment names the scope the
/// permission is checked at.
/// </summary>
public static class OperationsPermissions
{
    public const string BranchesRead = "operations.branches.read"; // Branch; company-wide lists at Global
    public const string BranchesManage = "operations.branches.manage"; // Global
    public const string TablesManage = "operations.tables.manage"; // Branch
    public const string MenuRead = "operations.menu.read"; // Branch; the company menu at Global
    public const string MenuManage = "operations.menu.manage"; // Global
    public const string BranchMenuManage = "operations.branch_menu.manage"; // Branch
    public const string IngredientsRead = "operations.ingredients.read"; // Global in 06.1
    public const string IngredientsManage = "operations.ingredients.manage"; // Global
    public const string RecipesRead = "operations.recipes.read"; // Global in 06.1 (company recipes)
    public const string RecipesManage = "operations.recipes.manage"; // Global (company recipes)
    public const string StockRead = "operations.stock.read"; // Branch
    public const string StockReceive = "operations.stock.receive"; // Branch
    public const string OrdersRead = "operations.orders.read"; // Branch
    public const string OrdersCreate = "operations.orders.create"; // Branch
    public const string OrdersPrepare = "operations.orders.prepare"; // Branch
    public const string PaymentsCollect = "operations.payments.collect"; // Branch
    public const string ShiftsRead = "operations.shifts.read"; // Branch
    public const string ShiftsOpen = "operations.shifts.open"; // Branch
    public const string ReportsSales = "operations.reports.sales"; // Branch
    public const string AuditRead = "operations.audit.read"; // Branch; records without a branch at Global

    public static readonly IReadOnlyList<string> All =
    [
        BranchesRead, BranchesManage, TablesManage, MenuRead, MenuManage, BranchMenuManage, IngredientsRead, IngredientsManage,
        RecipesRead, RecipesManage, StockRead, StockReceive, OrdersRead, OrdersCreate, OrdersPrepare, PaymentsCollect,
        ShiftsRead, ShiftsOpen, ReportsSales, AuditRead,
    ];

    /// <summary>
    /// The codes checked at Global only: changing company master data (BR-POS-006, permission matrix). A grant of them
    /// at a branch would do nothing, so the branch registry refuses it (ADR 0014, implementation review). Recipes left
    /// this set in 06.3: a branch grant of them manages that branch's own recipes (plan 06.3, decision 7).
    /// </summary>
    public static readonly IReadOnlySet<string> CompanyOnly = new HashSet<string>(StringComparer.Ordinal)
    {
        BranchesManage, MenuManage, IngredientsManage,
    };

    /// <summary>Whether a grant of the code may name a branch.</summary>
    public static bool Branchable(string code) => All.Contains(code) && !CompanyOnly.Contains(code);
}
