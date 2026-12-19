using FluentValidation;
using Mediator;
using Vietstar.Application;
using Vietstar.Database;
using Vietstar.Database.Pipeline;
using Vietstar.Operations.Branches.Persistence;
using Vietstar.Operations.Persistence;
using Vietstar.SharedKernel;

namespace Vietstar.Operations.Branches.Features;

/// <summary>Creates an active branch in the company's time zone (US-POS-001, BR-POS-012).</summary>
public sealed record CreateBranch(string Code, string Name, string Address, string? IdempotencyKey = null)
    : IAppCommand<BranchView>, IIdempotentCommand, ICompanyRequest
{
    static string IAppCommand<BranchView>.Name => "operations.branch.create";

    string? IIdempotentCommand.IdempotencyKey => string.IsNullOrEmpty(IdempotencyKey) ? null : IdempotencyKey;

    public byte[] CanonicalRequest() => CanonicalJson.Array().Text(Code).Text(Name).Text(Address).EndArray().ToUtf8Bytes();
}

internal sealed class CreateBranchValidator : AbstractValidator<CreateBranch>
{
    public CreateBranchValidator()
    {
        RuleFor(x => x.Code).NotNull().Matches("^[A-Z0-9]{2,10}$");
        RuleFor(x => x.Name).Must(name => Text.Fits(name, 100));
        RuleFor(x => x.Address).Must(address => Text.Fits(address, 300));
    }
}

internal sealed class CreateBranchAuthorizer(IAccessControl access) : IRequestAuthorizer<CreateBranch>
{
    public ValueTask AuthorizeAsync(CreateBranch request, OperationContext context, CancellationToken cancellationToken) =>
        OperationsAccess.RequireCompanyAsync(access, context, OperationsPermissions.BranchesManage, GrantLock.Shared, cancellationToken);
}

internal sealed class CreateBranchHandler(DatabaseSession session, AuditLog audit, IClock clock) : ICommandHandler<CreateBranch, BranchView>
{
    public async ValueTask<BranchView> Handle(CreateBranch command, CancellationToken cancellationToken)
    {
        var now = clock.UtcNow;
        var row = new BranchRow
        {
            Id = UuidV7.New(),
            Code = command.Code,
            Name = command.Name.Trim(),
            Address = command.Address.Trim(),
            Version = 1,
            CreatedAt = now,
            UpdatedAt = now,
        };
        var db = session.Db<OperationsDbContext>();
        db.Add(row);
        try
        {
            await db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
        }
        catch (Exception error) when (DatabaseErrors.IsUniqueViolation(error, BranchConfiguration.CodeKey))
        {
            throw new VietstarException(ErrorCode.Conflict, "a branch with this code exists");
        }
        await audit.AppendAsync(new AuditEntry("operations.branch.created", "operations.branch", row.Id)
        {
            BranchId = row.Id,
            Detail = new BranchCreatedDetail(new(row.Code), new(row.Name), new(row.Address)),
        }, cancellationToken).ConfigureAwait(false);
        return BranchViews.Of(row);
    }
}

internal static class BranchViews
{
    public static BranchView Of(BranchRow row) =>
        new(row.Id, row.Code, row.Name, row.Address, row.TimeZone, row.Status == BranchStatus.Active, row.Version);
}
