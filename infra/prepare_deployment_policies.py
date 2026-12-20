"""Generate account-specific IAM policies for the smogless-demo SAM stack.

The administrator creates both managed policies, then attaches only the deployer
policy to the IAM user. SAM applies the runtime policy as a permissions boundary
to its generated Lambda and Scheduler roles. No AWS calls are made here.
"""

import argparse
import json
from pathlib import Path
import re


STACK = "smogless-demo"
BOUNDARY_NAME = "BreathRouteRuntimeBoundary"
DEPLOYER_NAME = "BreathRouteDeployment"


def allow(actions: list[str], resources: str | list[str], **conditions) -> dict:
    statement = {"Effect": "Allow", "Action": actions, "Resource": resources}
    if conditions:
        statement["Condition"] = conditions
    return statement


def policies(account: str, region: str) -> dict[str, dict]:
    service_arn = f"arn:aws:{{service}}:{region}:{account}"
    stack = service_arn.format(service="cloudformation") + f":stack/{STACK}/*"
    functions = service_arn.format(service="lambda") + f":function:{STACK}-*"
    ingest = service_arn.format(service="lambda") + f":function:{STACK}-Ingest-*"
    table = service_arn.format(service="dynamodb") + f":table/{STACK}-Data-*"
    logs = service_arn.format(service="logs") + f":log-group:/aws/lambda/{STACK}-*"
    schedule = service_arn.format(service="scheduler") + f":schedule/default/{STACK}-hourly-refresh"
    roles = f"arn:aws:iam::{account}:role/{STACK}-*"
    boundary = f"arn:aws:iam::{account}:policy/{BOUNDARY_NAME}"
    bucket = f"arn:aws:s3:::smogless-artifacts-{account}-{region}"
    api = f"arn:aws:apigateway:{region}::"
    geo_places = f"arn:aws:geo-places:{region}::provider/default"
    api_service_role = f"arn:aws:iam::{account}:role/aws-service-role/ops.apigateway.amazonaws.com/AWSServiceRoleForAPIGateway"

    runtime = [
        allow(["dynamodb:GetItem", "dynamodb:PutItem"], table),
        allow(["logs:CreateLogGroup", "logs:CreateLogStream", "logs:PutLogEvents"], logs),
        allow(["lambda:InvokeFunction"], ingest),
        allow(["geo-places:SearchText"], geo_places),
        allow(["geo-places:ReverseGeocode"], geo_places),
        allow(["geo-places:SearchNearby"], geo_places),
        # Spoken air report (GET /v1/briefing). Polly speech has no resource to scope to.
        allow(["polly:SynthesizeSpeech"], "*"),
        # Lambda Tracing: Active. X-Ray trace uploads have no resource to scope to.
        allow(["xray:PutTraceSegments", "xray:PutTelemetryRecords"], "*"),
    ]
    # The deployer is responsible for provisioning. Generated runtime roles are
    # restricted by the boundary above and each role's policy in template.yaml.
    deployer = [
        allow(["cloudformation:CreateChangeSet", "cloudformation:DescribeChangeSet",
               "cloudformation:ExecuteChangeSet", "cloudformation:DeleteChangeSet",
               "cloudformation:DescribeStacks", "cloudformation:DescribeStackEvents",
               "cloudformation:DescribeStackResource", "cloudformation:DescribeStackResources",
               "cloudformation:ListStackResources", "cloudformation:ListChangeSets",
               "cloudformation:GetTemplate", "cloudformation:GetTemplateSummary",
               "cloudformation:TagResource", "cloudformation:UntagResource",
               "cloudformation:DeleteStack", "cloudformation:ContinueUpdateRollback",
               "cloudformation:CancelUpdateStack"], stack),
        allow(["cloudformation:CreateChangeSet"],
              f"arn:aws:cloudformation:{region}:aws:transform/Serverless-2016-10-31"),
        allow(["cloudformation:ValidateTemplate", "cloudformation:GetTemplateSummary",
               "cloudformation:ListStacks", "cloudformation:DescribeEvents"], "*",
              StringEquals={"aws:RequestedRegion": region}),
        allow(["s3:CreateBucket"], bucket, StringEquals={"s3:LocationConstraint": region}),
        allow(["s3:GetBucketLocation", "s3:GetBucketPublicAccessBlock", "s3:GetBucketPolicyStatus",
               "s3:ListBucket", "s3:ListBucketMultipartUploads", "s3:DeleteBucket"], bucket),
        allow(["s3:GetObject", "s3:GetObjectVersion", "s3:PutObject", "s3:DeleteObject",
               "s3:AbortMultipartUpload", "s3:ListMultipartUploadParts"], bucket + "/*"),
        allow(["lambda:CreateFunction", "lambda:GetFunction", "lambda:GetFunctionConfiguration",
               "lambda:GetFunctionConcurrency", "lambda:GetPolicy", "lambda:ListTags",
               "lambda:ListVersionsByFunction", "lambda:UpdateFunctionCode",
               "lambda:UpdateFunctionConfiguration", "lambda:DeleteFunction",
               "lambda:AddPermission", "lambda:RemovePermission", "lambda:TagResource",
               "lambda:UntagResource", "lambda:InvokeFunction"], functions),
        allow(["dynamodb:CreateTable", "dynamodb:DescribeTable", "dynamodb:UpdateTable",
               "dynamodb:DeleteTable", "dynamodb:DescribeTimeToLive", "dynamodb:UpdateTimeToLive",
               "dynamodb:DescribeContinuousBackups", "dynamodb:ListTagsOfResource",
               "dynamodb:TagResource", "dynamodb:UntagResource", "dynamodb:GetItem"], table),
        # HTTP API IDs are assigned by API Gateway. Scope management to the
        # regional HTTP API collection, rather than granting every AWS service.
        allow(["apigateway:GET", "apigateway:POST", "apigateway:PUT", "apigateway:PATCH",
               "apigateway:DELETE"], [api + "/apis", api + "/apis/*", api + "/tags/*"]),
        # CloudFormation's HTTP API stage creation also checks TagResource on
        # the stage collection ARN. AWS's public action reference lists HTTP
        # verbs, so use a service wildcard only on the stage resource paths.
        allow(["apigateway:*"], [api + "/apis/*/stages", api + "/apis/*/stages/*"]),
        allow(["scheduler:CreateSchedule", "scheduler:GetSchedule", "scheduler:UpdateSchedule",
               "scheduler:DeleteSchedule"], schedule),
        allow(["logs:DescribeLogStreams", "logs:GetLogEvents", "logs:FilterLogEvents",
               "logs:PutRetentionPolicy", "logs:DeleteLogGroup"], logs),
        allow(["logs:DescribeLogGroups"], "*", StringEquals={"aws:RequestedRegion": region}),
        allow(["iam:CreateRole", "iam:PutRolePermissionsBoundary", "iam:PutRolePolicy"], roles,
              StringEquals={"iam:PermissionsBoundary": boundary}),
        allow(["iam:GetRole", "iam:GetRolePolicy", "iam:ListRolePolicies",
               "iam:ListAttachedRolePolicies", "iam:ListRoleTags", "iam:ListInstanceProfilesForRole",
               "iam:TagRole", "iam:UntagRole", "iam:DeleteRolePolicy", "iam:DeleteRole"], roles),
        allow(["iam:AttachRolePolicy", "iam:DetachRolePolicy"], roles,
              StringEquals={"iam:PermissionsBoundary": boundary,
                            "iam:PolicyARN": ["arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole",
                                              "arn:aws:iam::aws:policy/AWSXrayWriteOnlyAccess"]}),
        # Monitoring in template.yaml: the health dashboard, the 5xx alarm and the optional budget.
        allow(["cloudwatch:PutDashboard", "cloudwatch:GetDashboard", "cloudwatch:DeleteDashboards"],
              f"arn:aws:cloudwatch::{account}:dashboard/{STACK}-health"),
        allow(["cloudwatch:PutMetricAlarm", "cloudwatch:DescribeAlarms", "cloudwatch:DeleteAlarms",
               "cloudwatch:TagResource"], service_arn.format(service="cloudwatch") + f":alarm:{STACK}-*"),
        allow(["budgets:ModifyBudget", "budgets:ViewBudget"], f"arn:aws:budgets::{account}:budget/{STACK}-monthly"),
        allow(["iam:PassRole"], roles,
              StringEquals={"iam:PassedToService": ["lambda.amazonaws.com", "scheduler.amazonaws.com"]}),
        allow(["iam:CreateServiceLinkedRole"], api_service_role,
              StringEquals={"iam:AWSServiceName": "ops.apigateway.amazonaws.com"}),
        allow(["iam:GetRole"], api_service_role),
    ]
    return {BOUNDARY_NAME: {"Version": "2012-10-17", "Statement": runtime},
            DEPLOYER_NAME: {"Version": "2012-10-17", "Statement": deployer}}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--account-id", required=True)
    parser.add_argument("--region", default="ap-south-1")
    parser.add_argument("--output", type=Path, default=Path(".local/aws-deployment"))
    args = parser.parse_args()
    if not re.fullmatch(r"\d{12}", args.account_id) or not re.fullmatch(r"[a-z]{2}-[a-z]+-\d+", args.region):
        parser.error("Provide a 12-digit AWS account ID and a standard AWS region code")
    args.output.mkdir(parents=True, exist_ok=True)
    for name, policy in policies(args.account_id, args.region).items():
        size = len(json.dumps(policy, separators=(",", ":")))
        if size > 6144:
            raise ValueError(f"{name} exceeds the IAM managed policy size limit")
        path = args.output / (name + ".json")
        path.write_text(json.dumps(policy, indent=2) + "\n", encoding="utf-8")
        print(f"{path} ({size} characters excluding whitespace)")


if __name__ == "__main__":
    main()
