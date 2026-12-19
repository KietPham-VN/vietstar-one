using FluentValidation;
using Mediator;
using Microsoft.EntityFrameworkCore;
using Vietstar.Application;
using Vietstar.Database;
using Vietstar.Database.Pipeline;
using Vietstar.Operations.Branches.Persistence;
using Vietstar.Operations.Persistence;
using Vietstar.SharedKernel;

namespace Vietstar.Operations.Branches.Features;

// US-POS-038, BR-POS-091 and 095: a table belongs to one branch, with a code unique there, and is deactivated, never
// deleted. Orders reference tables from increment 06.5 (dine-in); until then no table has an open order, so the check of
// AC-US-POS-038-03 has nothing to refuse (implementation plan 06.3, section 12).

/// <summary>Adds a table to an active branch.</summary>
public sealed record CreateTable(Guid BranchId, string Code, string? IdempotencyKey = null)
    : IAppCommand<TableView>, IIdempotentCommand, IBranchRequest
{
    static string IAppCommand<TableView>.Name => "operations.table.create";

    string? IIdempotentCommand.IdempotencyKey => string.IsNullOrEmpty(IdempotencyKey) ? null : IdempotencyKey;

    public byte[] CanonicalRequest() => CanonicalJson.Array().Text(BranchId.ToString("D")).Text(Code).EndArray().ToUtf8Bytes();
}

/// <summary>Changes a table's code, from the version the caller read.</summary>
public sealed record UpdateTable(Guid TableId, string Code, long ExpectedVersion, string? IdempotencyKey = null)
    : IAppCommand<TableView>, IIdempotentCommand, IBranchResourceRequest
{
    static string IAppCommand<TableView>.Name => "operations.table.update";

    string? IIdempotentCommand.IdempotencyKey => string.IsNullOrEmpty(IdempotencyKey) ? null : IdempotencyKey;

    public byte[] CanonicalRequest() => CanonicalJson.Array().Text(TableId.ToString("D")).Text(Code).Number(ExpectedVersion).EndArray().ToUtf8Bytes();
}

/// <summary>Deactivates or reactivates a table, from the version the caller read.</summary>
public sealed record SetTableActive(Guid TableId, bool Active, long ExpectedVersion, string? IdempotencyKey = null)
    : IAppCommand<TableView>, IIdempotentCommand, IBranchResourceRequest
{
    static string IAppCommand<TableView>.Name => "operations.table.set_active";

    string? IIdempotentCommand.IdempotencyKey => string.IsNullOrEmpty(IdempotencyKey) ? null : IdempotencyKey;

    public byte[] CanonicalRequest() =>
        CanonicalJson.Array().Text(TableId.ToString("D")).Number(Active ? 1 : 0).Number(ExpectedVersion).EndArray().ToUtf8Bytes();
}

/// <summary>The tables of a branch by code, inactive ones included.</summary>
/// <summary>A branch's tables by code, a page at a time (keyset, <see cref="NamePages"/>).</summary>
public sealed record ListTables(Guid BranchId, int PageSize = 0, string PageToken = "") : IAppQuery<Page<TableView>>, IBranchRequest
{
    static string IAppQuery<Page<TableView>>.Name => "operations.table.list";

    internal string Scope => $"tables-v1:{BranchId:D}";
}

/// <summary>Audit detail of a new table.</summary>
public sealed record TableCreatedDetail(AuditText Code) : IAuditDetail;

/// <summary>Audit detail of a table's new code.</summary>
public sealed record TableUpdatedDetail(Change<AuditText> Code) : IAuditDetail;

/// <summary>Audit detail of a table's deactivation or reactivation.</summary>
public sealed record TableStatusDetail(Change<bool> Active) : IAuditDetail;

internal static class TableCodes
{
    public static bool Valid(string? code) => Text.Fits(code, 10);
}

internal sealed class CreateTableValidator : AbstractValidator<CreateTable>
{
    public CreateTableValidator() => RuleFor(x => x.Code).Must(TableCodes.Valid).WithMessage("a code of 1 to 10 characters");
}

internal sealed class ListTablesValidator : AbstractValidator<ListTables>
{
    public ListTablesValidator() =>
        RuleFor(x => x).Must(x => NamePages.Valid(x.PageSize, x.PageToken, x.Scope)).WithMessage("a page size of 1 to 200 and a token of this list");
}

internal sealed class UpdateTableValidator : AbstractValidator<UpdateTable>
{
    public UpdateTableValidator()
    {
        RuleFor(x => x.Code).Must(TableCodes.Valid).WithMessage("a code of 1 to 10 characters");
        RuleFor(x => x.ExpectedVersion).GreaterThan(0);
    }
}

internal sealed class SetTableActiveValidator : AbstractValidator<SetTableActive>
{
    public SetTableActiveValidator() => RuleFor(x => x.ExpectedVersion).GreaterThan(0);
}

internal sealed class CreateTableAuthorizer(IAccessControl access) : IRequestAuthorizer<CreateTable>
{
    public ValueTask AuthorizeAsync(CreateTable request, OperationContext context, CancellationToken cancellationToken) =>
        OperationsAccess.RequireAtBranchAsync(access, context, OperationsPermissions.TablesManage, request.BranchId, GrantLock.Shared, cancellationToken);
}

internal sealed class UpdateTableAuthorizer(IAccessControl access, DatabaseSession session) : IRequestAuthorizer<UpdateTable>
{
    public async ValueTask AuthorizeAsync(UpdateTable request, OperationContext context, CancellationToken cancellationToken)
    {
        var branch = await Tables.BranchOfAsync(session, request.TableId, cancellationToken).ConfigureAwait(false);
        await OperationsAccess.RequireForResourceAsync(access, context, OperationsPermissions.TablesManage, branch, GrantLock.Shared, cancellationToken)
            .ConfigureAwait(false);
    }
}

internal sealed class SetTableActiveAuthorizer(IAccessControl access, DatabaseSession session) : IRequestAuthorizer<SetTableActive>
{
    public async ValueTask AuthorizeAsync(SetTableActive request, OperationContext context, CancellationToken cancellationToken)
    {
        var branch = await Tables.BranchOfAsync(session, request.TableId, cancellationToken).ConfigureAwait(false);
        await OperationsAccess.RequireForResourceAsync(access, context, OperationsPermissions.TablesManage, branch, GrantLock.Shared, cancellationToken)
            .ConfigureAwait(false);
    }
}

internal sealed class ListTablesAuthorizer(IAccessControl access) : IRequestAuthorizer<ListTables>
{
    public ValueTask AuthorizeAsync(ListTables request, OperationContext context, CancellationToken cancellationToken) =>
        OperationsAccess.RequireAtBranchAsync(access, context, OperationsPermissions.BranchesRead, request.BranchId, GrantLock.None, cancellationToken);
}

internal sealed class CreateTableHandler(DatabaseSession session, AuditLog audit, IClock clock) : ICommandHandler<CreateTable, TableView>
{
    public async ValueTask<TableView> Handle(CreateTable command, CancellationToken cancellationToken)
    {
        await BranchDirectory.RequireActiveAsync(session, command.BranchId, cancellationToken).ConfigureAwait(false);
        var now = clock.UtcNow;
        var row = new TableRow { Id = UuidV7.New(), BranchId = command.BranchId, Code = command.Code.Trim(), Version = 1, CreatedAt = now, UpdatedAt = now };
        var db = session.Db<OperationsDbContext>();
        db.Add(row);
        await Tables.SaveAsync(db, cancellationToken).ConfigureAwait(false);
        await audit.AppendAsync(new AuditEntry("operations.table.created", "operations.table", row.Id)
        {
            BranchId = row.BranchId,
            Detail = new TableCreatedDetail(new(row.Code)),
        }, cancellationToken).ConfigureAwait(false);
        return Tables.Of(row);
    }
}

internal sealed class UpdateTableHandler(DatabaseSession session, AuditLog audit, IClock clock) : ICommandHandler<UpdateTable, TableView>
{
    public async ValueTask<TableView> Handle(UpdateTable command, CancellationToken cancellationToken)
    {
        var db = session.Db<OperationsDbContext>();
        var row = await Tables.LockAsync(session, command.TableId, command.ExpectedVersion, cancellationToken).ConfigureAwait(false);
        var code = command.Code.Trim();
        var before = row.Code;
        (row.Code, row.Version, row.UpdatedAt) = (code, row.Version + 1, clock.UtcNow);
        await Tables.SaveAsync(db, cancellationToken).ConfigureAwait(false);
        await audit.AppendAsync(new AuditEntry("operations.table.updated", "operations.table", row.Id)
        {
            BranchId = row.BranchId,
            Detail = new TableUpdatedDetail(new(new(before), new(code))),
        }, cancellationToken).ConfigureAwait(false);
        return Tables.Of(row);
    }
}

internal sealed class SetTableActiveHandler(DatabaseSession session, AuditLog audit, IClock clock) : ICommandHandler<SetTableActive, TableView>
{
    public async ValueTask<TableView> Handle(SetTableActive command, CancellationToken cancellationToken)
    {
        var db = session.Db<OperationsDbContext>();
        var row = await Tables.LockAsync(session, command.TableId, command.ExpectedVersion, cancellationToken).ConfigureAwait(false);
        var active = row.Status == BranchStatus.Active;
        if (active == command.Active)
        {
            throw new VietstarException(ErrorCode.FailedPrecondition, active ? "the table is already active" : "the table is already inactive");
        }
        (row.Status, row.Version, row.UpdatedAt) = (command.Active ? BranchStatus.Active : BranchStatus.Inactive, row.Version + 1, clock.UtcNow);
        await db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
        await audit.AppendAsync(new AuditEntry("operations.table.status_changed", "operations.table", row.Id)
        {
            BranchId = row.BranchId,
            Detail = new TableStatusDetail(new(active, command.Active)),
        }, cancellationToken).ConfigureAwait(false);
        return Tables.Of(row);
    }
}

internal sealed class ListTablesHandler(DatabaseSession session) : IQueryHandler<ListTables, Page<TableView>>
{
    public async ValueTask<Page<TableView>> Handle(ListTables query, CancellationToken cancellationToken)
    {
        await BranchDirectory.RequireExistingAsync(session, query.BranchId, cancellationToken).ConfigureAwait(false);
        var size = NamePages.Size(query.PageSize);
        // The branch filter comes from the authorized request; the token can only move along it.
        var tables = session.Db<OperationsDbContext>().Set<TableRow>().AsNoTracking().Where(x => x.BranchId == query.BranchId);
        if (NamePages.After(query.PageToken, query.Scope) is { } after)
        {
            var (code, id) = (after.SortKey, after.TieBreaker);
            tables = tables.Where(x => EF.Functions.GreaterThan(ValueTuple.Create(x.Code, x.Id), ValueTuple.Create(code, id)));
        }
        var rows = await tables.OrderBy(x => x.Code).ThenBy(x => x.Id).Take(size.FetchLimit).ToListAsync(cancellationToken).ConfigureAwait(false);
        return NamePages.Of(rows, size, x => x.Code, x => x.Id, query.Scope, Tables.Of);
    }
}

internal static class Tables
{
    public static TableView Of(TableRow row) => new(row.Id, row.BranchId, row.Code, row.Status == BranchStatus.Active, row.Version);

    /// <summary>The stored branch of a table, or null when it does not exist (ADR 0014, point 5).</summary>
    public static async Task<Guid?> BranchOfAsync(DatabaseSession session, Guid table, CancellationToken cancellationToken) =>
        await session.Db<OperationsDbContext>().Set<TableRow>().Where(x => x.Id == table).Select(x => (Guid?)x.BranchId)
            .SingleOrDefaultAsync(cancellationToken).ConfigureAwait(false);

    /// <summary>Locks the table (<c>FOR UPDATE</c>), checks the caller's version and returns it tracked.</summary>
    public static async Task<TableRow> LockAsync(DatabaseSession session, Guid table, long expectedVersion, CancellationToken cancellationToken)
    {
        await RowLocks.VersionAsync(session.Sql("SELECT version FROM operations_tables WHERE id = $1 FOR UPDATE").With(table), expectedVersion, cancellationToken)
            .ConfigureAwait(false);
        return await session.Db<OperationsDbContext>().Set<TableRow>().SingleAsync(x => x.Id == table, cancellationToken).ConfigureAwait(false);
    }

    public static async Task SaveAsync(OperationsDbContext db, CancellationToken cancellationToken)
    {
        try
        {
            await db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
        }
        catch (Exception error) when (DatabaseErrors.IsUniqueViolation(error, TableConfiguration.CodeKey))
        {
            throw new VietstarException(ErrorCode.Conflict, "a table with this code exists at the branch");
        }
    }
}
