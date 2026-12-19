using FluentValidation;
using Mediator;
using Vietstar.Application;
using Vietstar.Database;
using Vietstar.Database.Pipeline;
using Vietstar.Operations.Branches;
using Vietstar.Operations.Persistence;
using Vietstar.Operations.Shifts.Persistence;
using Vietstar.SharedKernel;

namespace Vietstar.Operations.Shifts.Features;

/// <summary>
/// Opens the branch's shift with the counted opening cash in whole VND (US-POS-050). The opener is its participant.
/// Locking the branch row makes openings at one branch take turns: the second gets CONFLICT (ADR 0012, point 4).
/// </summary>
public sealed record OpenShift(Guid BranchId, long OpeningCash, string? IdempotencyKey = null)
    : IAppCommand<ShiftView>, IIdempotentCommand, IBranchRequest
{
    public const long MaxCash = 10_000_000_000;

    static string IAppCommand<ShiftView>.Name => "operations.shift.open";

    string? IIdempotentCommand.IdempotencyKey => string.IsNullOrEmpty(IdempotencyKey) ? null : IdempotencyKey;

    public byte[] CanonicalRequest() => CanonicalJson.Array().Text(BranchId.ToString("D")).Number(OpeningCash).EndArray().ToUtf8Bytes();
}

internal sealed class OpenShiftValidator : AbstractValidator<OpenShift>
{
    public OpenShiftValidator()
    {
        RuleFor(x => x.BranchId).NotEmpty();
        RuleFor(x => x.OpeningCash).InclusiveBetween(0, OpenShift.MaxCash);
    }
}

internal sealed class OpenShiftAuthorizer(IAccessControl access) : IRequestAuthorizer<OpenShift>
{
    public ValueTask AuthorizeAsync(OpenShift request, OperationContext context, CancellationToken cancellationToken) =>
        OperationsAccess.RequireAtBranchAsync(access, context, OperationsPermissions.ShiftsOpen, request.BranchId, GrantLock.Shared, cancellationToken);
}

internal sealed class OpenShiftHandler(DatabaseSession session, AuditLog audit, IRequestContext request, IClock clock)
    : ICommandHandler<OpenShift, ShiftView>
{
    public async ValueTask<ShiftView> Handle(OpenShift command, CancellationToken cancellationToken)
    {
        await BranchDirectory.LockActiveAsync(session, command.BranchId, cancellationToken).ConfigureAwait(false);
        await using (var open = session.Sql("SELECT 1 FROM operations_shifts WHERE branch_id = $1 AND status = 'open'").With(command.BranchId))
        {
            if (await open.ExecuteScalarAsync(cancellationToken).ConfigureAwait(false) is not null)
            {
                throw new VietstarException(ErrorCode.Conflict, "the branch already has an open shift");
            }
        }
        var now = clock.UtcNow;
        var opener = OperationsAccess.Staff(request.Current);
        var shift = new ShiftRow
        {
            Id = UuidV7.New(),
            BranchId = command.BranchId,
            BusinessDate = BusinessDate.Of(now),
            OpenedAt = now,
            OpenedBy = opener,
            OpeningCash = command.OpeningCash,
            Version = 1,
        };
        var db = session.Db<OperationsDbContext>();
        db.Add(shift);
        db.Add(new ShiftParticipantRow { ShiftId = shift.Id, UserId = opener, JoinedAt = now });
        db.Add(new CashEntryRow
        {
            Id = UuidV7.New(),
            BranchId = shift.BranchId,
            ShiftId = shift.Id,
            EntryType = CashEntryTypes.Opening,
            Amount = command.OpeningCash,
            RecordedAt = now,
            ActorId = opener,
        });
        try
        {
            await db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
        }
        catch (Exception error) when (DatabaseErrors.IsUniqueViolation(error, ShiftConfiguration.OpenKey))
        {
            throw new VietstarException(ErrorCode.Conflict, "the branch already has an open shift");
        }
        await audit.AppendAsync(new AuditEntry("operations.shift.opened", "operations.shift", shift.Id)
        {
            BranchId = command.BranchId,
            Detail = new ShiftOpenedDetail(shift.OpeningCash),
        }, cancellationToken).ConfigureAwait(false);
        return (await ShiftViews.OpenAsync(session, command.BranchId, cancellationToken).ConfigureAwait(false))!;
    }
}

/// <summary>The branch's open shift with its expected drawer cash (AC-US-POS-050-01).</summary>
public sealed record GetCurrentShift(Guid BranchId) : IAppQuery<CurrentShift>, IBranchRequest
{
    static string IAppQuery<CurrentShift>.Name => "operations.shift.current";
}

internal sealed class GetCurrentShiftAuthorizer(IAccessControl access) : IRequestAuthorizer<GetCurrentShift>
{
    public ValueTask AuthorizeAsync(GetCurrentShift request, OperationContext context, CancellationToken cancellationToken) =>
        OperationsAccess.RequireAtBranchAsync(access, context, OperationsPermissions.ShiftsRead, request.BranchId, GrantLock.None, cancellationToken);
}

internal sealed class GetCurrentShiftHandler(DatabaseSession session) : IQueryHandler<GetCurrentShift, CurrentShift>
{
    public async ValueTask<CurrentShift> Handle(GetCurrentShift query, CancellationToken cancellationToken)
    {
        await BranchDirectory.RequireExistingAsync(session, query.BranchId, cancellationToken).ConfigureAwait(false);
        return new CurrentShift(await ShiftViews.OpenAsync(session, query.BranchId, cancellationToken).ConfigureAwait(false));
    }
}

internal static class ShiftViews
{
    public static async Task<ShiftView?> OpenAsync(DatabaseSession session, Guid branch, CancellationToken cancellationToken)
    {
        ShiftView? view = null;
        await using (var command = session.Sql(
            """
            SELECT s.id, s.business_date, s.opened_at, s.opened_by, s.opening_cash, s.version,
                   coalesce((SELECT sum(amount) FROM operations_cash_entries e WHERE e.shift_id = s.id AND e.entry_type = 'cash_sale'), 0)::bigint,
                   coalesce((SELECT sum(amount) FROM operations_cash_entries e WHERE e.shift_id = s.id), 0)::bigint
            FROM operations_shifts s WHERE s.branch_id = $1 AND s.status = 'open'
            """).With(branch))
        {
            await using var reader = await command.ExecuteReaderAsync(cancellationToken).ConfigureAwait(false);
            if (await reader.ReadAsync(cancellationToken).ConfigureAwait(false))
            {
                view = new ShiftView(reader.GetGuid(0), branch, reader.GetFieldValue<DateOnly>(1), reader.GetFieldValue<DateTimeOffset>(2),
                    reader.GetGuid(3), reader.GetInt64(4), reader.GetInt64(6), reader.GetInt64(7), [], reader.GetInt64(5));
            }
        }
        if (view is null)
        {
            return null;
        }
        var participants = new List<Guid>();
        await using (var command = session.Sql("SELECT user_id FROM operations_shift_participants WHERE shift_id = $1 ORDER BY joined_at, user_id").With(view.Id))
        {
            await using var reader = await command.ExecuteReaderAsync(cancellationToken).ConfigureAwait(false);
            while (await reader.ReadAsync(cancellationToken).ConfigureAwait(false))
            {
                participants.Add(reader.GetGuid(0));
            }
        }
        return view with { Participants = participants };
    }
}

/// <summary>Audit detail of a new shift: the counted opening cash in whole VND (ADR 0015).</summary>
public sealed record ShiftOpenedDetail(long OpeningCash) : IAuditDetail;
