using FluentValidation;
using Mediator;
using Vietstar.Application;
using Vietstar.Database;
using Vietstar.Database.Pipeline;
using Vietstar.Operations.Branches.Persistence;
using Vietstar.SharedKernel;

namespace Vietstar.Operations.Branches.Features;

// US-POS-001 (editing) and US-POS-003 (deactivation and reactivation). Branches are company master data: managed at
// Global (permission matrix), never deleted (ADR 0014, point 9). The code cannot change: no request carries it.

/// <summary>Changes a branch's name and address, from the version the caller read.</summary>
public sealed record UpdateBranch(Guid BranchId, string Name, string Address, long ExpectedVersion, string? IdempotencyKey = null)
    : IAppCommand<BranchView>, IIdempotentCommand, ICompanyRequest
{
    static string IAppCommand<BranchView>.Name => "operations.branch.update";

    string? IIdempotentCommand.IdempotencyKey => string.IsNullOrEmpty(IdempotencyKey) ? null : IdempotencyKey;

    public byte[] CanonicalRequest() =>
        CanonicalJson.Array().Text(BranchId.ToString("D")).Text(Name).Text(Address).Number(ExpectedVersion).EndArray().ToUtf8Bytes();
}

/// <summary>Stops new operations at a branch; refused while it has an open shift or an unfinished order (BR-POS-009).</summary>
public sealed record DeactivateBranch(Guid BranchId, long ExpectedVersion, string? IdempotencyKey = null)
    : IAppCommand<BranchView>, IIdempotentCommand, ICompanyRequest
{
    static string IAppCommand<BranchView>.Name => "operations.branch.deactivate";

    string? IIdempotentCommand.IdempotencyKey => string.IsNullOrEmpty(IdempotencyKey) ? null : IdempotencyKey;

    public byte[] CanonicalRequest() => CanonicalJson.Array().Text(BranchId.ToString("D")).Number(ExpectedVersion).EndArray().ToUtf8Bytes();
}

/// <summary>Accepts operations at a deactivated branch again (AC-US-POS-003-04).</summary>
public sealed record ReactivateBranch(Guid BranchId, long ExpectedVersion, string? IdempotencyKey = null)
    : IAppCommand<BranchView>, IIdempotentCommand, ICompanyRequest
{
    static string IAppCommand<BranchView>.Name => "operations.branch.reactivate";

    string? IIdempotentCommand.IdempotencyKey => string.IsNullOrEmpty(IdempotencyKey) ? null : IdempotencyKey;

    public byte[] CanonicalRequest() => CanonicalJson.Array().Text(BranchId.ToString("D")).Number(ExpectedVersion).EndArray().ToUtf8Bytes();
}

/// <summary>What keeps a branch from being deactivated: its open shift and its unfinished orders.</summary>
public sealed record GetBranchActivity(Guid BranchId) : IAppQuery<BranchActivity>, ICompanyRequest
{
    static string IAppQuery<BranchActivity>.Name => "operations.branch.activity";
}

/// <summary>
/// The open work of a branch (BR-POS-009): whether a shift is open and how many orders with lines are unpaid or not
/// fully served. An order without lines blocks nothing (implementation plan 06.2, section 3, point 8).
/// </summary>
public sealed record BranchActivity(bool OpenShift, int UnfinishedOrders)
{
    public bool CanDeactivate => !OpenShift && UnfinishedOrders == 0;
}

/// <summary>Audit detail of a branch's creation (ADR 0015).</summary>
public sealed record BranchCreatedDetail(AuditText Code, AuditText Name, AuditText Address) : IAuditDetail;

/// <summary>Audit detail of an edit: each changed value before and after; unchanged ones are absent.</summary>
public sealed record BranchUpdatedDetail(Change<AuditText>? Name, Change<AuditText>? Address) : IAuditDetail;

/// <summary>Audit detail of a deactivation or reactivation.</summary>
public sealed record BranchStatusDetail(Change<bool> Active) : IAuditDetail;

internal sealed class UpdateBranchValidator : AbstractValidator<UpdateBranch>
{
    public UpdateBranchValidator()
    {
        RuleFor(x => x.Name).Must(name => Text.Fits(name, 100));
        RuleFor(x => x.Address).Must(address => Text.Fits(address, 300));
        RuleFor(x => x.ExpectedVersion).GreaterThan(0);
    }
}

internal sealed class DeactivateBranchValidator : AbstractValidator<DeactivateBranch>
{
    public DeactivateBranchValidator() => RuleFor(x => x.ExpectedVersion).GreaterThan(0);
}

internal sealed class ReactivateBranchValidator : AbstractValidator<ReactivateBranch>
{
    public ReactivateBranchValidator() => RuleFor(x => x.ExpectedVersion).GreaterThan(0);
}

internal sealed class UpdateBranchAuthorizer(IAccessControl access) : IRequestAuthorizer<UpdateBranch>
{
    public ValueTask AuthorizeAsync(UpdateBranch request, OperationContext context, CancellationToken cancellationToken) =>
        OperationsAccess.RequireCompanyAsync(access, context, OperationsPermissions.BranchesManage, GrantLock.Shared, cancellationToken);
}

internal sealed class DeactivateBranchAuthorizer(IAccessControl access) : IRequestAuthorizer<DeactivateBranch>
{
    public ValueTask AuthorizeAsync(DeactivateBranch request, OperationContext context, CancellationToken cancellationToken) =>
        OperationsAccess.RequireCompanyAsync(access, context, OperationsPermissions.BranchesManage, GrantLock.Shared, cancellationToken);
}

internal sealed class ReactivateBranchAuthorizer(IAccessControl access) : IRequestAuthorizer<ReactivateBranch>
{
    public ValueTask AuthorizeAsync(ReactivateBranch request, OperationContext context, CancellationToken cancellationToken) =>
        OperationsAccess.RequireCompanyAsync(access, context, OperationsPermissions.BranchesManage, GrantLock.Shared, cancellationToken);
}

internal sealed class GetBranchActivityAuthorizer(IAccessControl access) : IRequestAuthorizer<GetBranchActivity>
{
    public ValueTask AuthorizeAsync(GetBranchActivity request, OperationContext context, CancellationToken cancellationToken) =>
        OperationsAccess.RequireCompanyAsync(access, context, OperationsPermissions.BranchesManage, GrantLock.None, cancellationToken);
}

internal sealed class UpdateBranchHandler(DatabaseSession session, AuditLog audit, IClock clock) : ICommandHandler<UpdateBranch, BranchView>
{
    public async ValueTask<BranchView> Handle(UpdateBranch command, CancellationToken cancellationToken)
    {
        var before = await BranchChanges.LockAsync(session, command.BranchId, command.ExpectedVersion, cancellationToken).ConfigureAwait(false);
        var (name, address) = (command.Name.Trim(), command.Address.Trim());
        var after = await BranchChanges.SaveAsync(session, command.BranchId, name, address, before.Status, clock.UtcNow, cancellationToken)
            .ConfigureAwait(false);
        await audit.AppendAsync(new AuditEntry("operations.branch.updated", "operations.branch", command.BranchId)
        {
            BranchId = command.BranchId,
            Detail = new BranchUpdatedDetail(
                before.Name == name ? null : new(new(before.Name), new(name)),
                before.Address == address ? null : new(new(before.Address), new(address))),
        }, cancellationToken).ConfigureAwait(false);
        return after;
    }
}

internal sealed class DeactivateBranchHandler(DatabaseSession session, AuditLog audit, IClock clock) : ICommandHandler<DeactivateBranch, BranchView>
{
    public async ValueTask<BranchView> Handle(DeactivateBranch command, CancellationToken cancellationToken)
    {
        var before = await BranchChanges.LockAsync(session, command.BranchId, command.ExpectedVersion, cancellationToken).ConfigureAwait(false);
        if (before.Status == BranchStatus.Inactive)
        {
            throw new VietstarException(ErrorCode.FailedPrecondition, "the branch is already inactive");
        }
        // The branch row is locked: a shift cannot open and an order cannot be numbered until this commits.
        var activity = await BranchChanges.ActivityAsync(session, command.BranchId, cancellationToken).ConfigureAwait(false);
        if (activity.OpenShift)
        {
            throw new VietstarException(ErrorCode.FailedPrecondition, "the branch has an open shift");
        }
        if (activity.UnfinishedOrders > 0)
        {
            throw new VietstarException(ErrorCode.FailedPrecondition, $"the branch has {activity.UnfinishedOrders} unpaid or unfinished orders");
        }
        var after = await BranchChanges.SaveAsync(session, command.BranchId, before.Name, before.Address, BranchStatus.Inactive, clock.UtcNow, cancellationToken)
            .ConfigureAwait(false);
        await audit.AppendAsync(new AuditEntry("operations.branch.deactivated", "operations.branch", command.BranchId)
        {
            BranchId = command.BranchId,
            Detail = new BranchStatusDetail(new(true, false)),
        }, cancellationToken).ConfigureAwait(false);
        return after;
    }
}

internal sealed class ReactivateBranchHandler(DatabaseSession session, AuditLog audit, IClock clock) : ICommandHandler<ReactivateBranch, BranchView>
{
    public async ValueTask<BranchView> Handle(ReactivateBranch command, CancellationToken cancellationToken)
    {
        var before = await BranchChanges.LockAsync(session, command.BranchId, command.ExpectedVersion, cancellationToken).ConfigureAwait(false);
        if (before.Status == BranchStatus.Active)
        {
            throw new VietstarException(ErrorCode.FailedPrecondition, "the branch is already active");
        }
        var after = await BranchChanges.SaveAsync(session, command.BranchId, before.Name, before.Address, BranchStatus.Active, clock.UtcNow, cancellationToken)
            .ConfigureAwait(false);
        await audit.AppendAsync(new AuditEntry("operations.branch.reactivated", "operations.branch", command.BranchId)
        {
            BranchId = command.BranchId,
            Detail = new BranchStatusDetail(new(false, true)),
        }, cancellationToken).ConfigureAwait(false);
        return after;
    }
}

internal sealed class GetBranchActivityHandler(DatabaseSession session) : IQueryHandler<GetBranchActivity, BranchActivity>
{
    public async ValueTask<BranchActivity> Handle(GetBranchActivity query, CancellationToken cancellationToken)
    {
        await BranchDirectory.RequireExistingAsync(session, query.BranchId, cancellationToken).ConfigureAwait(false);
        return await BranchChanges.ActivityAsync(session, query.BranchId, cancellationToken).ConfigureAwait(false);
    }
}

/// <summary>The row work shared by the branch commands.</summary>
internal static class BranchChanges
{
    public sealed record Current(string Name, string Address, string Status);

    /// <summary>Locks the branch (<c>FOR UPDATE</c>) and checks the caller's version: NOT_FOUND, then ABORTED.</summary>
    public static async Task<Current> LockAsync(DatabaseSession session, Guid branch, long expectedVersion, CancellationToken cancellationToken)
    {
        await using var command = session.Sql("SELECT name, address, status, version FROM operations_branches WHERE id = $1 FOR UPDATE").With(branch);
        await using var reader = await command.ExecuteReaderAsync(cancellationToken).ConfigureAwait(false);
        if (!await reader.ReadAsync(cancellationToken).ConfigureAwait(false))
        {
            throw new VietstarException(ErrorCode.NotFound);
        }
        if (reader.GetInt64(3) != expectedVersion)
        {
            throw new VietstarException(ErrorCode.ConcurrencyConflict);
        }
        return new Current(reader.GetString(0), reader.GetString(1), reader.GetString(2));
    }

    /// <summary>Writes the values and advances the version; returns the branch as stored.</summary>
    public static async Task<BranchView> SaveAsync(
        DatabaseSession session, Guid branch, string name, string address, string status, DateTimeOffset now, CancellationToken cancellationToken)
    {
        await using var command = session.Sql(
            """
            UPDATE operations_branches SET name = $2, address = $3, status = $4, version = version + 1, updated_at = $5
            WHERE id = $1
            RETURNING id, code, name, address, time_zone, status, version
            """).With(branch).With(name).With(address).With(status).With(now);
        await using var reader = await command.ExecuteReaderAsync(cancellationToken).ConfigureAwait(false);
        await reader.ReadAsync(cancellationToken).ConfigureAwait(false);
        return new BranchView(reader.GetGuid(0), reader.GetString(1), reader.GetString(2), reader.GetString(3), reader.GetString(4),
            reader.GetString(5) == BranchStatus.Active, reader.GetInt64(6));
    }

    public static async Task<BranchActivity> ActivityAsync(DatabaseSession session, Guid branch, CancellationToken cancellationToken)
    {
        await using var command = session.Sql(
            """
            SELECT
                EXISTS (SELECT 1 FROM operations_shifts WHERE branch_id = $1 AND status = 'open'),
                (SELECT count(*) FROM operations_orders o
                 WHERE o.branch_id = $1
                   AND EXISTS (SELECT 1 FROM operations_order_lines l WHERE l.order_id = o.id)
                   AND (o.payment_status <> 'paid'
                        OR EXISTS (SELECT 1 FROM operations_order_lines l WHERE l.order_id = o.id AND l.status <> 'served')))
            """).With(branch);
        await using var reader = await command.ExecuteReaderAsync(cancellationToken).ConfigureAwait(false);
        await reader.ReadAsync(cancellationToken).ConfigureAwait(false);
        return new BranchActivity(reader.GetBoolean(0), (int)reader.GetInt64(1));
    }
}
